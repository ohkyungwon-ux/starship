// ─────────────────────────────────────────────────────────────────────────────
// 60_post.js — the frame pipeline: scene → HDR target → bloom → grade → tone map.
//
//   createPost(ctx) → { setSize(w, h), render(scene, camera, opts), params }
//
// The scene is rendered into a linear, half-float, multisampled target. A wide,
// soft bloom is built from it (bright pass, 13-tap downsample chain, tent
// upsample chain) and one last full-screen pass draws the finished picture into
// a rectangle of the canvas: exposure, a restrained grade, the ACES filmic
// curve, vignette, film grain, exact sRGB encoding, dither and fade.
//
// Three core only. All sizes are device pixels (the host keeps pixelRatio at 1).
// Every renderer setting touched here is put back before render() returns.
// ─────────────────────────────────────────────────────────────────────────────

function createPost(ctx) {
  const THREE = ctx.THREE;
  const renderer = ctx.renderer;
  const C = ctx.C;
  const lowTier = !!(ctx.quality && ctx.quality.tier === 'low');

  // Read every frame; the host may change any of these at any time.
  const DEFAULTS = {
    exposure: C.EXPOSURE,   // scene radiance → tone-curve input
    bloomStrength: 0.85,    // the bloom kernel is normalised: 1.0 adds back all the light the bright pass took
    bloomThreshold: 1.6,    // in exposed units (colour * exposure)
    bloomKnee: 0.8,         // half-width of the soft knee, in the same units as the threshold
    saturation: 0.88,
    vignette: 0.28,         // darkening reached at the picture corners
    grain: 0.03,
    time: 0,                // seeds grain and dither; the host writes timeline time here
  };
  const params = Object.assign({}, DEFAULTS);

  const BLOOM_CLAMP = 64;   // ceiling on exposed brightness entering the bloom (keeps fireflies out)
  const APRON = 2;          // texels of margin around the picture in every bloom level (see FRAG_DOWN)
  const MAX_LEVELS = 8;
  const REF_HEIGHT = 1080;  // the octave weights below are authored for a picture this tall
  // Share of the bloom carried by each octave of blur, for a 1080-pixel-tall picture: level 1 is the
  // half-resolution target (a blur of about 2 px standard deviation), level 6 the 1/64 one (about
  // 80 px). Sums to 1, and leans toward the wide octaves: a soft aureole, as in hazy air, rather
  // than a tight glare that would fatten the thin flames.
  // Other picture heights read this profile at fractional positions, so the glow keeps the same size
  // relative to the frame when the host changes resolution; near 1080 px that is a 6-level chain.
  const PROFILE = [0, 0.10, 0.14, 0.18, 0.21, 0.20, 0.17, 0];

  const finite = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);
  const between = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const profile = (x) => {
    if (!(x > 0) || x >= PROFILE.length - 1) return 0;
    const i = Math.floor(x), f = x - i;
    return PROFILE[i] * (1 - f) + PROFILE[i + 1] * f;
  };
  const scramble = (k) => {             // 32-bit integer hash (lowbias32)
    k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
    k = Math.imul(k ^ (k >>> 15), 0x846ca68b);
    return (k ^ (k >>> 16)) >>> 0;
  };

  // ── capabilities ───────────────────────────────────────────────────────────
  // Rendering to half-float colour buffers is an extension in WebGL 2. Without it the pipeline
  // drops to 8-bit targets and no bloom (scene light above 1.0 then clips, but nothing fails).
  let hdr = false;
  try {
    const ext = renderer.extensions;
    hdr = !!ext && (ext.has('EXT_color_buffer_float') === true || ext.has('EXT_color_buffer_half_float') === true);
  } catch (_) { hdr = false; }

  let samples = lowTier ? 0 : 4;
  if (samples > 0 && hdr) {
    try {
      // multisampled RGBA16F storage may offer fewer samples than 8-bit formats do (or none)
      const gl = renderer.getContext();
      const offered = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
      if (offered && typeof offered.length === 'number') {
        let most = 0;
        for (let i = 0; i < offered.length; i++) most = Math.max(most, offered[i] | 0);
        samples = Math.min(samples, most);
      }
    } catch (_) { /* keep the default: the framebuffer is checked again on first use */ }
  }

  // ── shaders ────────────────────────────────────────────────────────────────
  // Classic-style GLSL; three converts it to GLSL ES 3.00. Every function carries a "pp" prefix so
  // that nothing can collide with the helpers three puts in front of each fragment shader.
  // The shader text itself is kept to plain ASCII, comments included.
  const VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

  const GLSL_SHARED = /* glsl */`
// Negative, NaN and infinite texels become harmless: a comparison with NaN is false.
vec3 ppFinite(vec3 c) {
  return vec3(c.r > 0.0 ? min(c.r, 60000.0) : 0.0,
              c.g > 0.0 ? min(c.g, 60000.0) : 0.0,
              c.b > 0.0 ? min(c.b, 60000.0) : 0.0);
}
// ACES filmic tone curve (Narkowicz's fit of the reference rendering and sRGB output transforms).
vec3 ppFilmic(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
// Linear to sRGB, the exact piecewise transfer function.
vec3 ppEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, step(c, vec3(0.0031308)));
}
`;

  // Downsample by two with the 13-tap filter of Jimenez (2014): thirteen bilinear fetches that
  // weight a 6×6-texel footprint smoothly, so small bright shapes do not flicker as they move.
  //
  // Geometry: level sizes round up, and each destination texel covers exactly source texels 2i and
  // 2i+1 (uMap), so every fetch sits on a texel corner whatever the size. Mapping uv 0..1 onto
  // 0..1 instead would slide the taps onto texel centres across an odd-sized source, where
  // one-pixel highlights drop out or count double.
  // Border: nothing shines outside the picture, but glow must be free to spread out of it and back.
  // Every level therefore carries an apron of APRON texels around the picture, and beyond that
  // each bilinear fetch fades to black (WebGL has no clamp-to-border; the ramp reproduces one
  // exactly). Repeating edge texels instead makes a flame that touches the frame edge flare up;
  // a black border with no apron swallows half the glow of anything near the edge.
  //
  // With PP_PREFILTER the same pass is also the bright pass, applied per tap before averaging.
  const FRAG_DOWN = /* glsl */`
uniform sampler2D tSrc;
uniform vec4 uMap;           // destination uv to source uv (xy scale, zw offset)
uniform vec2 uSrcSize;       // source size, in texels
#ifdef PP_PREFILTER
uniform float uExposure;
uniform float uThreshold;
uniform float uKnee;
uniform float uClampMax;
#endif
varying vec2 vUv;
` + GLSL_SHARED + /* glsl */`
vec3 ppTap(vec2 st) {
  vec3 c = texture2D(tSrc, st).rgb;
#ifdef PP_PREFILTER
  c = ppFinite(c) * uExposure;
  float peak = max(c.r, max(c.g, c.b));
  float lim = min(peak, uClampMax);                       // hue-preserving clamp
  float soft = clamp(lim - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1.0e-4);            // quadratic knee around the threshold
  c *= max(soft, lim - uThreshold) / max(peak, 1.0e-4);
#endif
  vec2 inside = clamp(min(st, 1.0 - st) * uSrcSize + 0.5, 0.0, 1.0);    // black beyond the border
  return c * (inside.x * inside.y);
}
void main() {
  vec2 st = vUv * uMap.xy + uMap.zw;
  vec2 b = 1.0 / uSrcSize;     // one source texel
  vec2 a = 2.0 * b;            // two
  vec3 mid = ppTap(st);
  vec3 inner = ppTap(st + vec2(-b.x, -b.y)) + ppTap(st + vec2(b.x, -b.y))
             + ppTap(st + vec2(-b.x, b.y)) + ppTap(st + vec2(b.x, b.y));
  vec3 edges = ppTap(st + vec2(-a.x, 0.0)) + ppTap(st + vec2(a.x, 0.0))
             + ppTap(st + vec2(0.0, -a.y)) + ppTap(st + vec2(0.0, a.y));
  vec3 corners = ppTap(st + vec2(-a.x, -a.y)) + ppTap(st + vec2(a.x, -a.y))
               + ppTap(st + vec2(-a.x, a.y)) + ppTap(st + vec2(a.x, a.y));
  gl_FragColor = vec4((mid + inner) * 0.125 + edges * 0.0625 + corners * 0.03125, 1.0);
}
`;

  // Upsample the coarser level with a 3×3 tent and add this level's own share.
  const FRAG_UP = /* glsl */`
uniform sampler2D tLow;      // the coarser level, already accumulated
uniform sampler2D tCur;      // this level's downsample
uniform vec4 uMap;           // this level's uv to the coarser level's uv (xy scale, zw offset)
uniform vec2 uLowSize;       // size of tLow, in texels
uniform float uWLow;
uniform float uWCur;
varying vec2 vUv;
vec3 ppLow(vec2 st) {
  vec2 inside = clamp(min(st, 1.0 - st) * uLowSize + 0.5, 0.0, 1.0);    // black beyond the border
  return texture2D(tLow, st).rgb * (inside.x * inside.y);
}
void main() {
  vec2 st = vUv * uMap.xy + uMap.zw;
  vec2 a = 1.0 / uLowSize;
  vec3 s = ppLow(st) * 4.0;
  s += (ppLow(st + vec2(-a.x, 0.0)) + ppLow(st + vec2(a.x, 0.0))
      + ppLow(st + vec2(0.0, -a.y)) + ppLow(st + vec2(0.0, a.y))) * 2.0;
  s += ppLow(st + vec2(-a.x, -a.y)) + ppLow(st + vec2(a.x, -a.y))
     + ppLow(st + vec2(-a.x, a.y)) + ppLow(st + vec2(a.x, a.y));
  gl_FragColor = vec4(texture2D(tCur, vUv).rgb * uWCur + s * (uWLow * 0.0625), 1.0);
}
`;

  const FRAG_COMPOSITE = /* glsl */`
uniform sampler2D tScene;
uniform float uExposure;
uniform float uSaturation;
uniform vec3 uVignette;      // xy: uv to radius (1 at the corners), z: falloff
uniform float uGrain;
uniform float uFade;
uniform vec2 uOrigin;        // lower-left corner of the picture, in window pixels
uniform vec2 uNoiseShift;    // per-frame offset of the noise lattice (whole pixels)
#ifdef PP_BLOOM
uniform sampler2D tBloom;
uniform vec4 uBloomMap;      // picture uv to bloom uv (xy scale, zw offset)
uniform float uBloomStrength;
#ifdef PP_BICUBIC
uniform vec2 uBloomSize;     // size of tBloom, in texels
#endif
#endif
varying vec2 vUv;

  const vec3 PP_LUMA = vec3(0.2126, 0.7152, 0.0722);
  const vec3 PP_SHADOW_TINT = vec3(-0.065, 0.010, 0.040);   // offsets from 1.0: a hint of teal
  const vec3 PP_LIGHT_TINT = vec3(0.030, 0.000, -0.045);    // offsets from 1.0: neutral-warm
  const vec3 PP_LIFT = vec3(0.0017, 0.0022, 0.0024);        // display black, faintly cool
` + GLSL_SHARED + /* glsl */`
float ppHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 ppHash32(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

#ifdef PP_BLOOM
vec3 ppBloom(vec2 uvPicture) {
  vec2 st = uvPicture * uBloomMap.xy + uBloomMap.zw;      // lands inside the apron: no border in reach
#ifdef PP_BICUBIC
  // cubic B-spline reconstruction from four bilinear fetches: no blockiness from the half-size target
  vec2 pos = st * uBloomSize + 0.5;
  vec2 cell = floor(pos);
  vec2 f = pos - cell;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1;
  vec2 g1 = 1.0 - g0;
  vec2 t0 = (cell - 1.5 + w1 / g0) / uBloomSize;
  vec2 t1 = (cell + 0.5 + w3 / g1) / uBloomSize;
  return g0.y * (g0.x * texture2D(tBloom, t0).rgb + g1.x * texture2D(tBloom, vec2(t1.x, t0.y)).rgb)
       + g1.y * (g0.x * texture2D(tBloom, vec2(t0.x, t1.y)).rgb + g1.x * texture2D(tBloom, t1).rgb);
#else
  return texture2D(tBloom, st).rgb;
#endif
}
#endif

void main() {
  // scene-referred linear light, exposed; the bloom target is already in exposed units
  vec3 c = ppFinite(texture2D(tScene, vUv).rgb) * uExposure;
#ifdef PP_BLOOM
  c += ppBloom(vUv) * uBloomStrength;
#endif

  // grade, ahead of the tone curve: saturation, then a split tone that leaves the mid-tones alone
  float l = dot(c, PP_LUMA);
  c = max(vec3(0.0), mix(vec3(l), c, uSaturation));
  float v = sqrt(max(l, 0.0));
  float shade = 1.0 - smoothstep(0.06, 0.52, v);
  float light = smoothstep(0.62, 1.50, v);
  c *= 1.0 + shade * PP_SHADOW_TINT + light * PP_LIGHT_TINT;

  c = ppFilmic(c);
  c += PP_LIFT * (1.0 - c);                               // very slightly lifted blacks

  // vignette: the cos^4-like falloff of a real lens, scaled to reach the set strength at the corners
  vec2 q = (vUv - 0.5) * uVignette.xy;
  float fall = 1.0 + uVignette.z * dot(q, q);
  c /= fall * fall;

  vec3 s = ppEncode(c);

  // film grain, added to the encoded signal: constant there means luminance-weighted in linear light.
  // Mostly monochrome, strongest in the mid-tones, easing off toward black and white.
  vec2 pix = floor(gl_FragCoord.xy - uOrigin) + uNoiseShift;
  float mono = ppHash12(pix + vec2(11.0, 47.0)) + ppHash12(pix + vec2(131.0, 71.0)) - 1.0;
  vec3 tint = ppHash32(pix + vec2(59.0, 113.0)) - 0.5;
  float ls = dot(s, PP_LUMA);
  float gw = mix(0.5, 1.0, smoothstep(0.0, 0.22, ls)) * (1.0 - 0.65 * smoothstep(0.5, 1.0, ls));
  s += (mono * 0.62 + tint * 0.22) * (uGrain * gw);

  // triangular dither of one 8-bit step, so smooth sky gradients do not band
  vec3 tpdf = ppHash32(pix + vec2(173.0, 29.0)) + ppHash32(pix + vec2(7.0, 191.0)) - 1.0;
  s += tpdf * (1.0 / 255.0);

  gl_FragColor = vec4(clamp(s, 0.0, 1.0) * (1.0 - uFade), 1.0);
}
`;

  // Bare essentials, used only if the full composite will not compile on some driver.
  const FRAG_PLAIN = /* glsl */`
uniform sampler2D tScene;
uniform float uExposure;
uniform float uFade;
varying vec2 vUv;
` + GLSL_SHARED + /* glsl */`
void main() {
  vec3 c = ppFilmic(ppFinite(texture2D(tScene, vUv).rgb) * uExposure);
  gl_FragColor = vec4(ppEncode(c) * (1.0 - uFade), 1.0);
}
`;

  // ── materials and the full-screen triangle ─────────────────────────────────
  const makeMaterial = (name, fragmentShader, uniforms, defines) => new THREE.ShaderMaterial({
    name, uniforms, defines: defines || {},
    vertexShader: VERT, fragmentShader,
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    toneMapped: false, fog: false,
  });

  const uPrefilter = {
    tSrc: { value: null }, uMap: { value: new THREE.Vector4(1, 1, 0, 0) }, uSrcSize: { value: new THREE.Vector2(1, 1) },
    uExposure: { value: 1 }, uThreshold: { value: 1 }, uKnee: { value: 0 }, uClampMax: { value: BLOOM_CLAMP },
  };
  const uDown = { tSrc: { value: null }, uMap: { value: new THREE.Vector4(1, 1, 0, 0) }, uSrcSize: { value: new THREE.Vector2(1, 1) } };
  const uUp = {
    tLow: { value: null }, tCur: { value: null },
    uMap: { value: new THREE.Vector4(1, 1, 0, 0) }, uLowSize: { value: new THREE.Vector2(1, 1) },
    uWLow: { value: 1 }, uWCur: { value: 1 },
  };
  const uComposite = {
    tScene: { value: null }, tBloom: { value: null },
    uBloomMap: { value: new THREE.Vector4(1, 1, 0, 0) }, uBloomSize: { value: new THREE.Vector2(1, 1) }, uBloomStrength: { value: 0 },
    uExposure: { value: 1 }, uSaturation: { value: 1 }, uVignette: { value: new THREE.Vector3(1, 1, 0) },
    uGrain: { value: 0 }, uFade: { value: 0 },
    uOrigin: { value: new THREE.Vector2(0, 0) }, uNoiseShift: { value: new THREE.Vector2(0, 0) },
  };

  const matPrefilter = makeMaterial('PostBloomPrefilter', FRAG_DOWN, uPrefilter, { PP_PREFILTER: 1 });
  const matDown = makeMaterial('PostBloomDown', FRAG_DOWN, uDown);
  const matUp = makeMaterial('PostBloomUp', FRAG_UP, uUp);
  const matCompositeBloom = makeMaterial('PostCompositeBloom', FRAG_COMPOSITE, uComposite, lowTier ? { PP_BLOOM: 1 } : { PP_BLOOM: 1, PP_BICUBIC: 1 });
  const matComposite = makeMaterial('PostComposite', FRAG_COMPOSITE, uComposite);
  const matPlain = makeMaterial('PostCompositePlain', FRAG_PLAIN, uComposite);

  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  triangle.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const quad = new THREE.Mesh(triangle, matComposite);
  quad.frustumCulled = false;
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // Did three manage to compile and link the program of the material with this name?
  //  1 yes (as far as three reports), 0 not built yet, -1 no and the driver said why,
  //  -2 reported as not runnable without a word of explanation.
  const programState = (name) => {
    const list = renderer.info && renderer.info.programs;
    if (!list) return 1;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p || p.name !== name) continue;
      const d = p.diagnostics;
      if (!d || d.runnable !== false) return 1;
      return d.programLog || (d.vertexShader && d.vertexShader.log) || (d.fragmentShader && d.fragmentShader.log) ? -1 : -2;
    }
    return 0;
  };
  // A WebGL context that is dying gives empty answers until the loss is announced (a frame later):
  // its programs report "not runnable" with no log, and a framebuffer status comes back as 0 or
  // "unsupported". A context that really refuses something can say the very same. The host recovers
  // from a lost context by itself, so nothing may be given up for good on such an answer: it counts
  // only when a later frame, on a context that is not lost, repeats it. A refusal that names its
  // reason (a compile log, an incomplete attachment) is real and is acted on at once.
  let frame = 0;                        // render() calls so far
  const contextLost = () => {
    try {
      const gl = renderer.getContext();
      return !!gl && typeof gl.isContextLost === 'function' && gl.isContextLost() === true;
    } catch (_) { return false; }
  };
  const verdict = {}, looks = {}, doubts = {};
  // Draws the full-screen triangle into the bound target. Returns false once the material's shader is
  // known to be unusable, so the caller can step down to something simpler instead of leaving a
  // black frame.
  const draw = (material) => {
    quad.material = material;
    renderer.render(quad, quadCamera);
    const name = material.name;
    let v = verdict[name];
    if (v === undefined) {
      const s = programState(name);
      if (s === 1 || s === -1) v = verdict[name] = s;
      else if (contextLost()) doubts[name] = undefined;               // a lost context says nothing about the shader
      else if (s === 0) { if ((looks[name] = (looks[name] || 0) + 1) > 12) v = verdict[name] = 1; }
      else if (doubts[name] === undefined) doubts[name] = frame;      // unexplained: wait for a second frame
      else if (doubts[name] !== frame) v = verdict[name] = -1;        // a later frame agrees
    }
    return v !== -1;
  };

  // ── render targets ─────────────────────────────────────────────────────────
  const sceneOptions = {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: false,
    depthBuffer: true, stencilBuffer: false,
    resolveDepthBuffer: false, resolveStencilBuffer: false,   // only the colour is ever read back
    samples,
  };
  // 8-bit fallback: sRGB storage keeps the dark tones from banding (the GPU converts on write and read)
  if (!hdr) sceneOptions.colorSpace = THREE.SRGBColorSpace;
  const sceneRT = new THREE.WebGLRenderTarget(1, 1, sceneOptions);
  sceneRT.texture.name = 'post.scene';

  const makeBloomTarget = () => {
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
      generateMipmaps: false, depthBuffer: false, stencilBuffer: false, samples: 0,
    });
    rt.texture.name = 'post.bloom';
    return rt;
  };

  let width = 0, height = 0;            // size of the picture (and of the scene target)
  let levels = 0;                       // bloom levels in use
  const levelW = new Array(MAX_LEVELS).fill(1);     // target size of each level, apron included
  const levelH = new Array(MAX_LEVELS).fill(1);
  const weights = new Array(MAX_LEVELS).fill(0);
  const down = [], up = [];             // per level: its downsample, and the accumulated upsample
  let targetVerified = false;           // has the scene framebuffer been checked since it was (re)allocated?
  let refusedAt = -1;                   // frame on which that check first failed (-1: no open doubt)
  let bloomDead = false;                // a bloom shader would not compile: carry on without bloom
  let compositeDead = false;            // the full composite would not compile: use the plain one

  const freeBloom = () => {
    for (let i = 0; i < MAX_LEVELS; i++) {
      if (down[i]) down[i].dispose();
      if (up[i]) up[i].dispose();
    }
  };

  // Sizes and weights of the bloom chain for the current picture size.
  function layoutBloom() {
    const shift = Math.log2(REF_HEIGHT / height);     // level i sits at position i + shift of PROFILE
    let n = 0, bw = width, bh = height;
    for (let i = 1; i <= MAX_LEVELS; i++) {
      bw = Math.max(1, (bw + 1) >> 1);
      bh = Math.max(1, (bh + 1) >> 1);
      if (i > 1 && (i + shift > 6.9 || Math.min(bw, bh) < 2)) break;
      levelW[i - 1] = bw + 2 * APRON; levelH[i - 1] = bh + 2 * APRON;
      n = i;
    }
    // Octaves finer than level 1 or coarser than the last level fold into those two, so the
    // weights always total 1 and the glow keeps its energy at any resolution.
    weights.fill(0);
    for (let j = -16; j <= 16; j++) {
      const share = profile(j + shift);
      if (share > 0) weights[between(j, 1, n) - 1] += share;
    }
    levels = n;

    const live = hdr && !bloomDead;
    for (let i = 0; i < MAX_LEVELS; i++) {
      if (live && i < n) {
        if (!down[i]) down[i] = makeBloomTarget();
        down[i].setSize(levelW[i], levelH[i]);
      } else if (down[i]) down[i].dispose();
      if (live && i < n - 1) {
        if (!up[i]) up[i] = makeBloomTarget();
        up[i].setSize(levelW[i], levelH[i]);
      } else if (up[i]) up[i].dispose();
    }
  }

  function setSize(w, h) {
    const cap = (renderer.capabilities && renderer.capabilities.maxTextureSize) || 4096;
    w = between(Math.round(finite(w, 1)), 1, cap);
    h = between(Math.round(finite(h, 1)), 1, cap);
    if (w === width && h === height) return;          // nothing to reallocate
    width = w; height = h;
    sceneRT.setSize(w, h);
    targetVerified = false;
    layoutBloom();
  }

  // Binds the scene target and, once per allocation, makes sure the GPU accepted its storage.
  // A refusal is otherwise silent (a black picture), so step down: no MSAA first, then 8-bit.
  // Returns 1 when the target can be drawn into, 0 when nothing works, and -1 on the frame an
  // unexplained refusal is first seen: no picture that frame, and the step down only if the next
  // frame agrees (see the note at `frame`).
  function bindSceneTarget() {
    renderer.setRenderTarget(sceneRT);
    if (targetVerified) return 1;
    let gl = null;
    try { gl = renderer.getContext(); } catch (_) { gl = null; }
    if (!gl || typeof gl.checkFramebufferStatus !== 'function') { targetVerified = true; return 1; }
    for (let attempt = 0; attempt < 3; attempt++) {
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (contextLost()) { refusedAt = -1; return 1; }                // ask again once the context is back
      if (status === gl.FRAMEBUFFER_COMPLETE) { targetVerified = true; refusedAt = -1; return 1; }
      if ((!status || status === gl.FRAMEBUFFER_UNSUPPORTED) && refusedAt === -1) { refusedAt = frame; return -1; }
      if (sceneRT.samples > 0) {
        console.warn('[post] multisampled scene target refused; continuing without MSAA');
        sceneRT.samples = 0;
      } else if (hdr) {
        console.warn('[post] half-float scene target refused; continuing with 8-bit targets and no bloom');
        hdr = false;
        sceneRT.texture.type = THREE.UnsignedByteType;
        sceneRT.texture.colorSpace = THREE.SRGBColorSpace;
        freeBloom();
      } else {
        return 0;
      }
      sceneRT.dispose();                               // reallocated by the next bind
      renderer.setRenderTarget(sceneRT);
    }
    return 0;
  }

  // Bright pass and the two chains. Returns the finished bloom texture (exposed units, level-1 size),
  // or null if one of its shaders is unusable.
  function renderBloom(exposure, threshold, knee) {
    // Texel t of a level is picture texel t - APRON of that level, and covers texels 2i and 2i+1 of
    // the level above (the scene itself has no apron). The uv maps below are those relations.
    const n = levels;
    uPrefilter.tSrc.value = sceneRT.texture;
    uPrefilter.uMap.value.set(2 * levelW[0] / width, 2 * levelH[0] / height, -2 * APRON / width, -2 * APRON / height);
    uPrefilter.uSrcSize.value.set(width, height);
    uPrefilter.uExposure.value = exposure;
    uPrefilter.uThreshold.value = threshold;
    uPrefilter.uKnee.value = knee;
    renderer.setRenderTarget(down[0]);
    if (!draw(matPrefilter)) return null;

    for (let i = 1; i < n; i++) {
      const sw = levelW[i - 1], sh = levelH[i - 1];
      uDown.tSrc.value = down[i - 1].texture;
      uDown.uMap.value.set(2 * levelW[i] / sw, 2 * levelH[i] / sh, -APRON / sw, -APRON / sh);
      uDown.uSrcSize.value.set(sw, sh);
      renderer.setRenderTarget(down[i]);
      if (!draw(matDown)) return null;
    }

    let low = down[n - 1], wLow = weights[n - 1];
    for (let i = n - 2; i >= 0; i--) {
      const lw = levelW[i + 1], lh = levelH[i + 1];
      uUp.tLow.value = low.texture;
      uUp.tCur.value = down[i].texture;
      uUp.uMap.value.set(levelW[i] / (2 * lw), levelH[i] / (2 * lh), APRON / (2 * lw), APRON / (2 * lh));
      uUp.uLowSize.value.set(lw, lh);
      uUp.uWLow.value = wLow;
      uUp.uWCur.value = weights[i];
      renderer.setRenderTarget(up[i]);
      if (!draw(matUp)) return null;
      low = up[i]; wLow = 1;
    }
    return low.texture;                                // with a single level this is down[0], whose weight is 1
  }

  // ── the frame ──────────────────────────────────────────────────────────────
  const savedViewport = new THREE.Vector4(), savedScissor = new THREE.Vector4();
  const savedClear = new THREE.Color(), bufferSize = new THREE.Vector2();
  const BLACK = new THREE.Color(0, 0, 0);

  function render(scene, camera, opts) {
    if (!scene || !camera) return;
    // Nothing can be drawn into a lost context, and three only hears of the loss from a later event:
    // until then it would still try, and can throw on the empty answers it gets.
    if (contextLost()) {
      refusedAt = -1;                                  // whatever was in doubt, the loss explains it
      for (const name in doubts) doubts[name] = undefined;
      return;
    }
    frame++;
    const o = opts || {};
    const pr = renderer.getPixelRatio() || 1;

    // destination rectangle on the canvas: device pixels, y from the bottom
    const rx = finite(o.x, 0), ry = finite(o.y, 0);
    let rw = finite(o.w, 0), rh = finite(o.h, 0);
    if (!(rw >= 1) || !(rh >= 1)) {
      renderer.getDrawingBufferSize(bufferSize);
      if (!(rw >= 1)) rw = width > 0 ? width : Math.max(1, bufferSize.x);
      if (!(rh >= 1)) rh = height > 0 ? height : Math.max(1, bufferSize.y);
    }
    if (width === 0 || height === 0) setSize(rw, rh);  // the host normally calls setSize first

    // parameters, read afresh every frame and kept inside ranges the shaders are safe with
    const exposure = between(finite(params.exposure, DEFAULTS.exposure), 0, 1000);
    const strength = between(finite(params.bloomStrength, DEFAULTS.bloomStrength), 0, 100);
    const threshold = Math.max(0, finite(params.bloomThreshold, DEFAULTS.bloomThreshold));
    const knee = between(finite(params.bloomKnee, DEFAULTS.bloomKnee), 0, threshold);
    const saturation = between(finite(params.saturation, DEFAULTS.saturation), 0, 2);
    const vignette = between(finite(params.vignette, DEFAULTS.vignette), 0, 0.95);
    const grain = between(finite(params.grain, DEFAULTS.grain), 0, 1);
    const time = finite(params.time, 0);
    const fade = between(finite(o.fade, 0), 0, 1);

    // everything this function changes on the renderer
    const prevTarget = renderer.getRenderTarget();
    const prevFace = renderer.getActiveCubeFace();
    const prevMip = renderer.getActiveMipmapLevel();
    renderer.getViewport(savedViewport);
    renderer.getScissor(savedScissor);
    const prevScissorTest = renderer.getScissorTest();
    renderer.getClearColor(savedClear);
    const prevClearAlpha = renderer.getClearAlpha();
    const prevAutoClear = renderer.autoClear;
    const prevAutoClearColor = renderer.autoClearColor;
    const prevAutoClearDepth = renderer.autoClearDepth;
    const prevAutoClearStencil = renderer.autoClearStencil;
    const prevToneMapping = renderer.toneMapping;
    const prevInfoAutoReset = renderer.info.autoReset;

    try {
      // ── 1. the scene, into the linear HDR target (cleared to black) ──
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setClearColor(BLACK, 1);
      renderer.autoClear = true;
      renderer.autoClearColor = true;
      renderer.autoClearDepth = true;
      renderer.autoClearStencil = true;
      const bound = bindSceneTarget();
      if (bound < 0) return;                           // an open doubt about the fresh target: no picture this frame
      if (!bound) throw new Error('post: no usable render target');
      // A clear only reaches buffers whose write masks are open, and the passes below end every
      // frame with depth writes off; open them before three clears and draws.
      const glState = renderer.state;
      if (glState && glState.buffers) {
        glState.buffers.color.setMask(true);
        glState.buffers.depth.setMask(true);
      }
      renderer.render(scene, camera);                  // a multisampled target is resolved as this returns

      // ── 2. bloom ──
      // autoClear stays on for these passes. Each one overwrites every pixel, but only a clear tells a
      // tile-based GPU (phones, Apple silicon) that it need not load the target's old contents first.
      renderer.info.autoReset = false;                 // keep the scene's draw-call counts readable
      let bloomTexture = null;
      if (hdr && !bloomDead && levels > 0 && strength > 0 && down[0]) {
        bloomTexture = renderBloom(exposure, threshold, knee);
        if (!bloomTexture) {
          console.warn('[post] bloom shaders unusable; continuing without bloom');
          bloomDead = true;
          freeBloom();
        }
      }

      // ── 3. composite into the canvas rectangle ──
      uComposite.tScene.value = sceneRT.texture;
      uComposite.tBloom.value = bloomTexture;
      uComposite.uBloomMap.value.set(width / (2 * levelW[0]), height / (2 * levelH[0]), APRON / levelW[0], APRON / levelH[0]);
      uComposite.uBloomSize.value.set(levelW[0], levelH[0]);
      uComposite.uBloomStrength.value = strength;
      uComposite.uExposure.value = exposure;
      uComposite.uSaturation.value = saturation;
      const diagonal = Math.hypot(rw, rh) || 1;
      uComposite.uVignette.value.set(2 * rw / diagonal, 2 * rh / diagonal, 1 / Math.sqrt(1 - vignette) - 1);
      uComposite.uGrain.value = grain;
      uComposite.uFade.value = fade;
      uComposite.uOrigin.value.set(rx, ry);
      // a fresh noise pattern whenever timeline time moves, the same pattern whenever it comes back
      const seed = scramble((Math.floor(time * 4096) | 0) ^ 0x2545f491);
      uComposite.uNoiseShift.value.set(seed & 1023, (seed >>> 10) & 1023);

      renderer.autoClear = false;                      // what is on the canvas is the host's; the pass covers the rectangle
      renderer.setRenderTarget(null);
      renderer.setViewport(rx / pr, ry / pr, rw / pr, rh / pr);
      renderer.setScissor(rx / pr, ry / pr, rw / pr, rh / pr);
      renderer.setScissorTest(true);

      let ok = false;
      if (bloomTexture) {
        ok = draw(matCompositeBloom);
        if (!ok) { console.warn('[post] bloom composite unusable; continuing without bloom'); bloomDead = true; freeBloom(); }
      }
      if (!ok && !compositeDead) {
        ok = draw(matComposite);
        if (!ok) { console.warn('[post] full composite unusable; continuing with the plain one'); compositeDead = true; }
      }
      if (!ok) ok = draw(matPlain);
      if (!ok) throw new Error('post: the composite shader did not compile');
    } finally {
      // viewport and scissor setters act on whatever is bound, so restore them against the canvas
      renderer.setRenderTarget(null);
      renderer.setViewport(savedViewport);
      renderer.setScissor(savedScissor);
      renderer.setScissorTest(prevScissorTest);
      renderer.setRenderTarget(prevTarget, prevFace, prevMip);
      renderer.setClearColor(savedClear, prevClearAlpha);
      renderer.autoClear = prevAutoClear;
      renderer.autoClearColor = prevAutoClearColor;
      renderer.autoClearDepth = prevAutoClearDepth;
      renderer.autoClearStencil = prevAutoClearStencil;
      renderer.toneMapping = prevToneMapping;
      renderer.info.autoReset = prevInfoAutoReset;
    }
  }

  return { setSize, render, params };
}
