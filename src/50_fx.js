// ─────────────────────────────────────────────────────────────────────────────
// 50_fx.js — flame, smoke and vapour visuals.
//
// Drawing only. Nothing here is simulated or stepped: every moving thing is a
// closed-form function of timeline time (world effects) or of the values the
// host hands to plume.set() (flames), so the picture at time t is always the
// same, whichever way the viewer scrubs.
//
//   createFX(ctx, opts) -> { world, light, createPlume(ship, opts), update(state), hide() }
//
// opts (all optional) point the same effects at another vehicle and timeline: choreo, T, home (body centre on the
// arms), engineY, plumeMax, mount, pad, vents ([x, y, z] offsets from home), haze (strength of the exhaust haze), and light
// (share an existing engine light: adding one per vehicle would make every lit material pay for both).
// ─────────────────────────────────────────────────────────────────────────────
function createFX(ctx, opts) {
  opts = opts || {};
  const THREE = ctx.THREE;
  const C = ctx.C;
  const T = opts.T || C.T;
  const HOME = opts.home || C.CATCH;
  const ENGINE_Y = opts.engineY !== undefined ? opts.engineY : C.SHIP.engineY;
  const PLUME_MAX = opts.plumeMax || C.SHIP.plumeMax;
  const VENTS = opts.vents || [[-4.6, 4, 0], [-4.0, -21.5, 2.2]];
  const HAZE = opts.haze || 1;
  const M = opts.mount || C.MOUNT;                         // the pad cloud rolls off this mount
  const PAD = opts.pad || null;                            // { from, to, power }: a launch's cloud instead of a catch's
  const low = !!(ctx.quality && ctx.quality.tier === 'low');
  const cache = ctx.cache || (ctx.cache = {});
  const NOISE = ctx.glsl.noise;
  const FOG = ctx.glsl.fog;
  const choreo = opts.choreo || ctx.choreo || null;

  // Look-tuning constants (all visual, all safe to tweak).
  const TUNE = {
    // Candela at mean visual throttle 1.0. The film's mean throttle only runs
    // 0.25 to 0.63 near the tower, whose charcoal paint has an albedo of about
    // 0.06: this value gives it a clear warm glow from 60 m and a strong one at
    // 20 m without burning out the pale landing rails.
    engineLightPeak: 1.2e4,
    flareDrift: new THREE.Vector3(-0.28, 1.0, 0.0).normalize(),  // world direction the start-up fireball is left behind in
    renderOrderSmoke: 40,
    renderOrderFlame: 50,
    renderOrderFlare: 51,
  };

  const sat = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);
  const sstep = (a, b, x) => { const u = sat((x - a) / (b - a)); return u * u * (3 - 2 * u); };
  const num = (x, fallback) => (typeof x === 'number' && x === x ? x : fallback);

  // Blend presets. RGB is added (flames) or composited premultiplied (smoke);
  // the destination alpha of the HDR target is left untouched either way.
  // forceSinglePass keeps a double-sided transparent mesh to ONE draw call.
  const BLEND_ADD = {
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    forceSinglePass: true, fog: false, toneMapped: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  };
  const BLEND_PREMULT = {
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    forceSinglePass: true, fog: false, toneMapped: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  };

  // ── Tileable cloud-noise texture (R, G, B = three independent fbm fields) ──
  // One or two fetches of this replace a dozen hash evaluations per smoke
  // fragment, which matters when a puff fills the frame.
  function getNoiseTexture() {
    if (cache.fxNoiseTex) return cache.fxNoiseTex;
    const N = 256;
    const rnd = ctx.rng(90117);
    const data = new Uint8Array(N * N * 4);
    const ease = (x) => x * x * (3 - 2 * x);
    for (let ch = 0; ch < 3; ch++) {
      const octaves = [];
      let cells = 4;
      for (let o = 0; o < 5; o++) {
        const g = new Float32Array(cells * cells);
        for (let i = 0; i < g.length; i++) g[i] = rnd();
        octaves.push({ cells, g });
        cells *= 2;
      }
      const field = new Float32Array(N * N);
      let mean = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          let v = 0, amp = 0.5;
          for (let o = 0; o < octaves.length; o++) {
            const oc = octaves[o];
            const n = oc.cells;
            const fx = (x / N) * n, fy = (y / N) * n;
            const ix = Math.floor(fx), iy = Math.floor(fy);
            const tx = ease(fx - ix), ty = ease(fy - iy);
            const x0 = ix % n, x1 = (ix + 1) % n, y0 = iy % n, y1 = (iy + 1) % n;
            const a = oc.g[y0 * n + x0], b = oc.g[y0 * n + x1];
            const c = oc.g[y1 * n + x0], d = oc.g[y1 * n + x1];
            v += amp * (a + (b - a) * tx + (c - a + (a - b - c + d) * tx) * ty);
            amp *= 0.5;
          }
          field[y * N + x] = v;
          mean += v;
        }
      }
      // normalise every channel to mean 0.5 and the same spread, whatever the seed gave
      mean /= N * N;
      let dev = 0;
      for (let i = 0; i < field.length; i++) dev += (field[i] - mean) * (field[i] - mean);
      const k = 0.21 / (Math.sqrt(dev / field.length) || 1);
      for (let i = 0; i < field.length; i++) data[i * 4 + ch] = Math.round(sat(0.5 + (field[i] - mean) * k) * 255);
    }
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    cache.fxNoiseTex = tex;
    return tex;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1) ENGINE FLAMES (ship-local; the engines fire toward -Y)
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // One merged mesh holds, for each of the three engines, three nested open
  // tubes (halo, body, core) shaped in the vertex shader plus a stack of
  // cross-section discs. The tubes fake volume with |N.V|; the discs take over
  // when the camera looks along the flame, where a tube alone would vanish.
  // Everything is additive, so one draw call covers all of it.

  const FLAME_VS = /* glsl */`
attribute vec3 aSel;       // one-hot engine selector
attribute float aLayer;    // 0 halo, 1 body, 2 core, 3 cross-section disc
uniform mat3 uAnchors;     // columns = the three nozzle exits (ship-local)
uniform vec3 uMid;         // the point the jets draw together toward, at the nozzle plane
uniform vec3 uThrottle;
uniform vec2 uGimbalSC;    // (sin g, cos g)
uniform float uTimeP;
uniform float uLenMax;
uniform float uNozzleR;
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vWAxis;
varying vec4 vTube;        // s along this layer, layer id, throttle, metres from the nozzle
varying vec4 vAux;         // ring direction (or disc corner), engine seed, fog * flicker
${NOISE}
${FOG}
float fxProfile(float s, float a0, float a1) {
  return (a0 + a1 * smoothstep(0.0, 0.42, s)) * pow(max(1.0 - s, 0.0), 0.6);
}
void main() {
  float thr = clamp(dot(uThrottle, aSel), 0.0, 1.0);
  float lit = step(0.002, thr);
  float eSeed = dot(aSel, vec3(0.0, 1.0, 2.0));
  float lenFull = uLenMax * pow(max(thr, 0.0001), 0.8);
  float widthK = 0.82 + 0.28 * thr;
  float lenK = 1.0;
  float a0 = 1.15;
  float a1 = 3.0;
  float rough = 1.5;
  float bulgeK = 0.3;
  if (aLayer > 2.5) { lenK = 0.9; a0 = 1.2; a1 = 2.4; rough = 0.0; bulgeK = 0.0; }
  else if (aLayer > 1.5) { lenK = 0.55; a0 = 0.8; a1 = 0.7; rough = 0.5; bulgeK = 1.0; }
  else if (aLayer > 0.5) { lenK = 0.95; a0 = 1.0; a1 = 2.0; rough = 1.0; bulgeK = 1.0; }
  float s = position.y;
  float d = s * lenFull * lenK;
  float r = uNozzleR * widthK * fxProfile(s, a0, a1);
  // barrel-shock bulges close to the nozzle
  float lam = 2.6 + 1.3 * thr;
  float shockEnv = 1.0 - smoothstep(0.0, 0.34 * lenFull + 0.01, d);
  r *= 1.0 + 0.08 * bulgeK * shockEnv * cos(6.28318 * d / lam);
  // ripples that travel downstream and grow toward the tail
  float n = vnoise3(vec3(position.x * 1.4 + eSeed * 5.3, position.z * 1.4 - eSeed * 2.1, d * 0.17 - uTimeP * 9.0));
  r *= 1.0 + (n - 0.5) * 0.5 * rough * smoothstep(0.03, 0.55, s);
  // the centre line wanders a little near the tail (same for all layers of one engine)
  float sf = d / max(lenFull, 0.001);
  vec2 cw = vec2(vnoise(vec2(d * 0.05 - uTimeP * 3.3, 3.7 + eSeed * 11.0)),
                 vnoise(vec2(d * 0.05 - uTimeP * 3.3, 19.2 + eSeed * 11.0))) - 0.5;
  cw *= 2.6 * sf * sf * (0.5 + 0.5 * thr);
  vec3 ax = vec3(uGimbalSC.x, -uGimbalSC.y, 0.0);   // exhaust direction, gimballed about +Z
  vec3 ux = vec3(uGimbalSC.y, uGimbalSC.x, 0.0);
  vec3 nl = ux * position.x + vec3(0.0, 0.0, position.z);
  // neighbouring jets draw together: the three flames close into one downstream
  vec3 anchor = uAnchors * aSel;
  vec3 toMid = uMid - anchor;
  cw += toMid.xz * (0.72 * smoothstep(0.0, 0.5, sf));
  vec3 lp = anchor + lit * (ax * d + nl * r + ux * cw.x + vec3(0.0, 0.0, cw.y));
  vec4 wp = modelMatrix * vec4(lp, 1.0);
  vWPos = wp.xyz;
  vWNrm = mat3(modelMatrix) * nl;
  vWAxis = mat3(modelMatrix) * ax;
  float flick = 0.9 + 0.2 * vnoise(vec2(uTimeP * 14.0, 5.0 + eSeed * 7.7));
  float fogT = 1.0 - fogFactor(length(wp.xyz - cameraPosition));
  vTube = vec4(s, aLayer, thr, d);
  vAux = vec4(position.x, position.z, eSeed, fogT * flick * lit);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

  const FLAME_FS = /* glsl */`
uniform float uTimeP;
uniform float uGain;
uniform float uLenMax;
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vWAxis;
varying vec4 vTube;
varying vec4 vAux;
${NOISE}
void main() {
  float s = vTube.x;
  float layer = vTube.y;
  float thr = vTube.z;
  float d = vTube.w;
  vec3 V = normalize(cameraPosition - vWPos);
  vec3 A = normalize(vWAxis);
  float av = abs(dot(A, V));
  float sinT = sqrt(max(1.0 - av * av, 0.0));
  float lenFull = uLenMax * pow(max(thr, 0.0001), 0.8);
  float sf = clamp(d / max(lenFull, 0.001), 0.0, 1.0);          // fraction of the whole flame
  float power = (0.6 + 0.4 * thr) * smoothstep(0.0, 0.12, thr);
  vec3 col = vec3(0.0);
  if (layer > 2.5) {
    // cross-section disc: only shows when looking along the flame
    float r2 = dot(vAux.xy, vAux.xy);
    float g = max(exp(-3.2 * r2) - 0.0408, 0.0);
    vec3 c = mix(vec3(1.0, 0.45, 0.55), vec3(1.0, 0.22, 0.06), smoothstep(0.1, 0.9, sf));
    float gI = mix(2.0, 0.4, smoothstep(0.0, 0.8, sf)) * (1.0 - smoothstep(0.75, 1.0, s));
    col = c * (gI * g * pow(av, 5.0));
  } else {
    vec3 N = normalize(vWNrm);
    float nv = abs(dot(N, V));
    float k = max(sinT, 0.35);
    float vol = pow(min(nv / k, 1.0), 1.3) / k;                   // chord length through the tube
    float lam = 2.6 + 1.3 * thr;
    float diamond = pow(0.5 + 0.5 * cos(6.28318 * d / lam - 0.9), 3.0) * (1.0 - smoothstep(0.0, 0.34, sf));
    vec3 q = vec3(vAux.x * 1.7 + vAux.z * 3.1, vAux.y * 1.7 - vAux.z * 1.3, d * 0.26 - uTimeP * 17.0);
    float n = 0.65 * vnoise3(q) + 0.35 * vnoise3(q * vec3(2.3, 2.3, 2.9) + 7.7);
    if (layer < 0.5) {
      // halo: soft salmon-orange envelope
      vec3 c = mix(vec3(1.0, 0.16, 0.20), vec3(1.0, 0.22, 0.05), smoothstep(0.1, 0.8, sf));
      float gI = mix(0.6, 0.28, sf) * (1.0 - smoothstep(0.8, 1.0, s));
      col = c * (gI * (0.6 + 0.8 * n) * pow(vol, 1.5));
    } else if (layer < 1.5) {
      // body: pink-magenta at the nozzle, salmon mid-way, orange at the tail
      // (The palette is far more saturated than it will look: these radiances sit on
      // the shoulder of the tone curve, usually on top of a bright sky.)
      vec3 c = mix(vec3(1.0, 0.14, 0.30), vec3(1.0, 0.17, 0.13), smoothstep(0.04, 0.45, sf));
      c = mix(c, vec3(1.0, 0.22, 0.045), smoothstep(0.5, 0.95, sf));
      float gI = mix(4.5, 0.55, smoothstep(0.0, 0.85, sf)) * (1.0 - smoothstep(0.86, 1.0, s));
      col = c * (gI * (0.62 + 0.76 * n) * (1.0 + 0.4 * diamond) * vol);
    } else {
      // core: blinding white-pink, with faint shock diamonds
      vec3 c = mix(vec3(1.0, 0.70, 0.80), vec3(1.0, 0.45, 0.42), smoothstep(0.2, 1.0, s));
      float gI = mix(20.0, 3.0, smoothstep(0.0, 0.55, s)) * (1.0 - smoothstep(0.5, 1.0, s));
      col = c * (gI * (0.8 + 0.4 * n) * (1.0 + 0.9 * diamond) * vol);
    }
    col *= smoothstep(0.0, 0.012, s);
  }
  gl_FragColor = vec4(col * (power * vAux.w * uGain), 1.0);
}
`;

  // Start-up flare sprites (camera-facing quads living in the ship's frame):
  //   kind 0  fuel-rich fire lobe: ragged, nearly opaque orange-yellow
  //   kind 1  sooty smoke
  //   kind 2  nozzle glow / ignition flash (additive)
  // Ages are driven by the start-up progress the host passes in, never by a clock.
  const FLARE_VS = /* glsl */`
attribute vec3 aSel;       // one-hot engine selector
attribute vec4 aP;         // kind, birth (progress), life (progress), diameter (m)
attribute vec4 aR;         // four random numbers
uniform mat3 uAnchors;
uniform vec3 uThrottle;
uniform vec3 uStartup;
uniform vec2 uGimbalSC;
uniform vec3 uDrift;       // world direction in which the fireball is left behind
varying vec2 vUv;
varying vec4 vInfo;        // kind, age, seed, gain
varying vec3 vFx;          // fog transmittance, fog factor, flash mix
${FOG}
void main() {
  float prog = dot(uStartup, aSel);
  float thr = clamp(dot(uThrottle, aSel), 0.0, 1.0);
  float kind = aP.x;
  float run = step(0.0005, prog) * step(prog, 0.9995);
  float ageRaw = (prog - aP.y) / max(aP.z, 0.001);
  float live = run * step(0.0, ageRaw) * step(ageRaw, 1.0);
  float age = clamp(ageRaw, 0.0, 1.0);
  float ea = 1.0 - (1.0 - age) * (1.0 - age);
  vec3 ax = vec3(uGimbalSC.x, -uGimbalSC.y, 0.0);
  vec3 ux = vec3(uGimbalSC.y, uGimbalSC.x, 0.0);
  float ang = aR.x * 6.28318;
  vec3 lat = ux * cos(ang) + vec3(0.0, 0.0, sin(ang));
  vec3 lc = uAnchors * aSel;
  float size = aP.w;
  float gain = 0.0;
  float driftLen = 0.0;
  float flashMix = 0.0;
  if (kind < 0.5) {
    lc += ax * (0.9 + (2.0 + 7.5 * aR.y) * ea) + lat * ((0.3 + 2.8 * aR.z) * ea);
    driftLen = (5.0 + 15.0 * aR.w) * pow(age, 1.25);
    size *= 0.28 + 0.72 * smoothstep(0.0, 0.55, age);
    gain = live * smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.5, 1.0, age));
  } else if (kind < 1.5) {
    lc += ax * (2.0 + 5.0 * aR.y * ea) + lat * ((0.8 + 3.2 * aR.z) * ea);
    driftLen = (7.0 + 13.0 * aR.w) * pow(age, 1.1);
    size *= 0.35 + 0.65 * ea;
    gain = live * smoothstep(0.0, 0.2, age) * (1.0 - smoothstep(0.55, 1.0, age));
  } else {
    float flash = run * smoothstep(0.0, 0.06, prog) * (1.0 - smoothstep(0.3, 0.75, prog));
    float burn = smoothstep(0.0, 0.08, thr) * (0.4 + 0.6 * thr);
    lc += ax * 0.7;
    size *= 0.55 + 0.45 * thr + 0.9 * flash;
    gain = burn + 1.5 * flash;
    flashMix = 1.5 * flash / max(gain, 0.001);
  }
  vec4 wc = modelMatrix * vec4(lc, 1.0);
  wc.xyz += uDrift * driftLen;
  vec4 mv = viewMatrix * wc;
  float ff = fogFactor(length(mv.xyz));
  float rot = aR.x * 12.566 + age * (aR.z - 0.5) * 1.6;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 corner = position.xy;
  vUv = vec2(corner.x * cs - corner.y * sn, corner.x * sn + corner.y * cs);
  mv.xy += corner * (size * 0.5 * step(0.0005, gain));
  vInfo = vec4(kind, age, aR.y * 37.0 + aR.w * 11.0, gain);
  vFx = vec3(1.0 - ff, ff, flashMix);
  gl_Position = projectionMatrix * mv;
}
`;

  const FLARE_FS = /* glsl */`
uniform sampler2D uNoise;
uniform float uTimeP;
uniform vec3 uSkyColor;
varying vec2 vUv;
varying vec4 vInfo;
varying vec3 vFx;
${FOG}
void main() {
  float kind = vInfo.x;
  float age = vInfo.y;
  float seed = vInfo.z;
  float gain = vInfo.w;
  // fetch first, branch afterwards (keeps the texture derivatives well defined)
  vec2 q = vUv * 0.21 + vec2(fract(seed * 0.137), fract(seed * 0.291));
  float n1 = texture2D(uNoise, q + vec2(0.0, -0.11 * uTimeP)).r;
  float n2 = texture2D(uNoise, q * 2.7 + vec2(0.07 * uTimeP, -0.23 * uTimeP)).g;
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0 || gain < 0.0005) discard;
  float n = 0.62 * n1 + 0.38 * n2;
  float body = pow(max(1.0 - r2, 0.0), 1.15);
  vec3 rgb = vec3(0.0);
  float alpha = 0.0;
  if (kind > 1.5) {
    float g = max(exp(-5.0 * r2) - 0.0067, 0.0);
    float hot = exp(-30.0 * r2);
    vec3 c = mix(vec3(1.0, 0.55, 0.70), vec3(1.0, 0.36, 0.08), vFx.z);
    rgb = c * ((g * 2.0 + hot * 9.0) * gain * vFx.x);
  } else if (kind < 0.5) {
    float dens = body * (0.25 + 1.5 * n) - (0.16 + 0.5 * age);
    float f = smoothstep(0.0, 0.5, dens);
    float heat = clamp(f * (1.05 - 0.8 * age) * (0.3 + 0.75 * n2), 0.0, 1.0);
    // Deep red edge -> orange -> yellow heart. Far more saturated than it will
    // look: the tone curve pulls bright colours toward yellow and white.
    vec3 c = mix(vec3(1.5, 0.10, 0.01), vec3(5.5, 0.32, 0.02), smoothstep(0.0, 0.5, heat));
    c = mix(c, vec3(10.0, 1.1, 0.10), smoothstep(0.45, 1.0, heat));
    float w = f * gain;
    alpha = 0.88 * w;                                  // sooty flame: nearly opaque, so the orange holds against a bright sky
    rgb = c * (w * vFx.x) + uFogColor * (vFx.y * alpha);
  } else {
    float dens = body * (0.3 + 1.2 * n) - (0.12 + 0.45 * age);
    alpha = smoothstep(0.0, 0.45, dens) * gain * 0.32;
    vec3 c = vec3(0.075, 0.062, 0.055) * uSkyColor * (0.7 + 0.6 * n2);
    c += vec3(0.9, 0.20, 0.03) * (0.5 * (1.0 - age) * (1.0 - age));   // lit from inside by the fire
    c = mix(c, uFogColor, vFx.y);
    rgb = c * alpha;
  }
  gl_FragColor = vec4(rgb, alpha);
}
`;

  // Merged flame geometry: `position` holds (cos phi, s, sin phi) for tubes and
  // (corner.x, s, corner.z) for the cross-section discs; the vertex shader does
  // the rest. Independent of the ship, so every plume shares it.
  function getFlameGeometry(lite) {
    const key = lite ? 'fxFlameGeoLite' : 'fxFlameGeoFull';
    if (cache[key]) return cache[key];
    const RS = lite ? 10 : (low ? 14 : 20);        // radial segments
    const AS = lite ? 14 : (low ? 20 : 28);        // axial segments
    const SL = lite ? 8 : (low ? 14 : 22);         // cross-section discs per engine
    const pos = [], sel = [], lay = [], idx = [];
    let base = 0;
    for (let e = 0; e < 3; e++) {
      const s0 = e === 0 ? 1 : 0, s1 = e === 1 ? 1 : 0, s2 = e === 2 ? 1 : 0;
      for (let layer = 0; layer < 3; layer++) {
        for (let j = 0; j <= AS; j++) {
          const s = Math.pow(j / AS, 1.35);         // rings packed toward the nozzle
          for (let i = 0; i <= RS; i++) {
            const ph = (i / RS) * Math.PI * 2;
            pos.push(Math.cos(ph), s, Math.sin(ph));
            sel.push(s0, s1, s2);
            lay.push(layer);
          }
        }
        for (let j = 0; j < AS; j++) {
          for (let i = 0; i < RS; i++) {
            const a = base + j * (RS + 1) + i, b = a + 1, c = a + RS + 1, d = c + 1;
            idx.push(a, c, b, b, c, d);
          }
        }
        base += (AS + 1) * (RS + 1);
      }
      for (let k = 0; k < SL; k++) {
        const s = Math.pow((k + 0.5) / SL, 1.2);
        pos.push(-1, s, -1, 1, s, -1, 1, s, 1, -1, s, 1);
        for (let v = 0; v < 4; v++) { sel.push(s0, s1, s2); lay.push(3); }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        base += 4;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aSel', new THREE.Float32BufferAttribute(sel, 3));
    g.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
    g.setIndex(idx);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, ENGINE_Y - 0.5 * PLUME_MAX, 0), 0.7 * PLUME_MAX);
    cache[key] = g;
    return g;
  }

  // Instanced quads for the start-up flare. Also ship-independent and shared.
  function getFlareGeometry(lite) {
    const key = lite ? 'fxFlareGeoLite' : 'fxFlareGeoFull';
    if (cache[key]) return cache[key];
    const nFire = lite ? 8 : (low ? 10 : 16);
    const nSoot = lite ? 2 : (low ? 3 : 5);
    const nGlow = lite ? 0 : 1;
    const rnd = ctx.rng(lite ? 7711 : 7723);
    const rows = [];
    for (let e = 0; e < 3; e++) {
      for (let i = 0; i < nSoot; i++) {
        const b = 0.22 + 0.38 * (i + rnd()) / nSoot;
        rows.push({ order: b, e, kind: 1, b, life: 0.995 - b, size: 7 + 6 * rnd(), r: [rnd(), rnd(), rnd(), rnd()] });
      }
      for (let i = 0; i < nFire; i++) {
        const b = 0.55 * (i + 0.2 + 0.6 * rnd()) / nFire;
        const life = Math.min(0.32 + 0.13 * rnd(), 0.995 - b);
        rows.push({ order: 10 + b, e, kind: 0, b, life, size: 5.5 + 5.0 * rnd(), r: [rnd(), rnd(), rnd(), rnd()] });
      }
      for (let i = 0; i < nGlow; i++) {
        rows.push({ order: 20, e, kind: 2, b: 0, life: 1, size: 5.0, r: [rnd(), rnd(), rnd(), rnd()] });
      }
    }
    // soot first, then fire from oldest to youngest (the hot young lobes end up on top), glow last
    rows.sort((p, q) => p.order - q.order);
    const n = rows.length;
    const aSel = new Float32Array(n * 3), aP = new Float32Array(n * 4), aR = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const w = rows[i];
      aSel[i * 3 + w.e] = 1;
      aP.set([w.kind, w.b, w.life, w.size], i * 4);
      aR.set(w.r, i * 4);
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aSel', new THREE.InstancedBufferAttribute(aSel, 3));
    g.setAttribute('aP', new THREE.InstancedBufferAttribute(aP, 4));
    g.setAttribute('aR', new THREE.InstancedBufferAttribute(aR, 4));
    g.instanceCount = n;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, ENGINE_Y - 4, 0), 40);
    cache[key] = g;
    return g;
  }

  // createPlume(ship, opts) -> { group, set(params) }
  //   opts.mid: [x, z] the jets converge on (default: the middle of the three); opts.gain: brightness factor.
  //   The host parents `group` to ship.group. Each plume owns its uniforms
  //   (including its own clock, uTimeP), so a copy that is set() once stays frozen.
  //   Draw calls: flames 1 + flare sprites 1. In lite mode the sprite mesh is only
  //   visible while a start-up flare is running, so a burning lite plume is 1 call.
  function createPlume(ship, plumeOpts) {
    const po = plumeOpts || {};
    const lite = po.lite === true;
    const group = new THREE.Group();
    group.name = lite ? 'fxPlumeLite' : 'fxPlume';

    // nozzle exits -> columns of a mat3 (fallback: a 1.05 m triangle at the engine plane)
    const src = ship && ship.engineAnchors;
    const a = [];
    for (let i = 0; i < 3; i++) {
      const p = src && src[i];
      if (p && typeof p.x === 'number') {
        a.push(p.x, p.y, p.z);
      } else {
        const ang = (i / 3) * Math.PI * 2 + Math.PI / 2;
        a.push(Math.cos(ang) * 1.05, ENGINE_Y, Math.sin(ang) * 1.05);
      }
    }
    const anchors = new THREE.Matrix3().set(a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]);

    const mid = po.mid ? new THREE.Vector3(po.mid[0], a[1], po.mid[1])
      : new THREE.Vector3((a[0] + a[3] + a[6]) / 3, (a[1] + a[4] + a[7]) / 3, (a[2] + a[5] + a[8]) / 3);

    const own = {
      uAnchors: { value: anchors },
      uThrottle: { value: new THREE.Vector3(0, 0, 0) },
      uStartup: { value: new THREE.Vector3(0, 0, 0) },
      uGimbalSC: { value: new THREE.Vector2(0, 1) },
      uTimeP: { value: 0 },
      uNozzleR: { value: num(ship && ship.nozzleRadius, 0.65) },
    };

    const flameMat = new THREE.ShaderMaterial(Object.assign({
      name: 'fxFlame',
      uniforms: {
        uFogColor: ctx.shared.uFogColor,
        uFogDensity: ctx.shared.uFogDensity,
        uAnchors: own.uAnchors,
        uThrottle: own.uThrottle,
        uGimbalSC: own.uGimbalSC,
        uTimeP: own.uTimeP,
        uNozzleR: own.uNozzleR,
        uMid: { value: mid },
        uGain: { value: num(po.gain, 1) },
        uLenMax: { value: PLUME_MAX },
      },
      vertexShader: FLAME_VS,
      fragmentShader: FLAME_FS,
    }, BLEND_ADD));

    const flareMat = new THREE.ShaderMaterial(Object.assign({
      name: 'fxFlare',
      uniforms: {
        uFogColor: ctx.shared.uFogColor,
        uFogDensity: ctx.shared.uFogDensity,
        uSkyColor: ctx.shared.uSkyColor,
        uNoise: { value: getNoiseTexture() },
        uAnchors: own.uAnchors,
        uThrottle: own.uThrottle,
        uStartup: own.uStartup,
        uGimbalSC: own.uGimbalSC,
        uTimeP: own.uTimeP,
        uDrift: { value: TUNE.flareDrift },
      },
      vertexShader: FLARE_VS,
      fragmentShader: FLARE_FS,
    }, BLEND_PREMULT));

    const flame = new THREE.Mesh(getFlameGeometry(lite), flameMat);
    flame.name = 'fxFlameTubes';
    flame.frustumCulled = false;
    flame.renderOrder = TUNE.renderOrderFlame;
    flame.visible = false;

    const flare = new THREE.Mesh(getFlareGeometry(lite), flareMat);
    flare.name = 'fxStartupFlare';
    flare.frustumCulled = false;
    flare.renderOrder = TUNE.renderOrderFlare;
    flare.visible = false;

    group.add(flame, flare);

    const inFlare = (p) => p > 0.0005 && p < 0.9995;

    // set({ throttle: [a, b, c], startup: [a, b, c], gimbal: radians, time: seconds })
    function set(params) {
      if (!params) return;
      const th = params.throttle, su = params.startup;
      if (th) own.uThrottle.value.set(sat(th[0]), sat(th[1]), sat(th[2]));
      if (su) own.uStartup.value.set(sat(su[0]), sat(su[1]), sat(su[2]));
      if (typeof params.gimbal === 'number' && params.gimbal === params.gimbal) {
        const g = Math.max(-0.6, Math.min(0.6, params.gimbal));
        own.uGimbalSC.value.set(Math.sin(g), Math.cos(g));       // +g swings the exhaust toward local +X
      }
      if (typeof params.time === 'number' && params.time === params.time) own.uTimeP.value = params.time;
      const tv = own.uThrottle.value, sv = own.uStartup.value;
      const burning = tv.x > 0.002 || tv.y > 0.002 || tv.z > 0.002;
      const flaring = inFlare(sv.x) || inFlare(sv.y) || inFlare(sv.z);
      flame.visible = burning;
      flare.visible = lite ? flaring : (flaring || burning);
    }

    return { group, set };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2) WORLD-SPACE EFFECTS
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // Every soft particle of the scene (start-up puffs, exhaust haze, pad cloud,
  // venting) is one instance of ONE instanced quad mesh. The vertex shader
  // derives position, size and opacity from per-instance constants and uTime:
  //   p(tau) = origin + (v0 - wind) * (1 - exp(-k tau)) / k + wind * tau  (+ buoyancy, meander)
  // which is the closed form of "starts at v0, relaxes to the wind". Emitters
  // that run for a long time (venting) reuse their instances periodically; the
  // cycle index is again a pure function of time.
  const PART_VS = /* glsl */`
attribute vec3 aOrigin;
attribute vec4 aVel;       // xyz velocity (m/s), w = softness: 0 billowing puff, 1 thin veil of smoke
attribute vec4 aTime;      // first birth, lifetime, period (0 = one shot), last allowed birth
attribute vec4 aShape;     // start diameter, end diameter, drag (1/s), buoyancy (m/s)
attribute vec4 aLook;      // seed, peak alpha, fade-in fraction, fade-out start
attribute vec4 aMisc;      // erosion, vent flag, meander, response to the flame light
attribute vec4 aColA;      // rgb young albedo, a = emissive at birth
attribute vec4 aColB;      // rgb old albedo,   a = wind factor
uniform float uTime;
uniform vec2 uWind;
uniform vec3 uFlamePos;
uniform float uFlameI;
uniform float uVent;
uniform vec3 uSunDir;
varying vec2 vUv;
varying vec2 vDisk;
varying vec4 vCol;         // albedo, opacity
varying vec4 vPar;         // age, seed, erosion, emissive
varying vec3 vSunV;
varying vec3 vUpV;
varying vec4 vFlameV;      // view-space direction to the flame, strength
varying vec3 vEnv;         // fog factor, world height, softness
${NOISE}
${FOG}
void main() {
  float tRel = uTime - aTime.x;
  float per = aTime.z;
  float cyc = per > 0.0 ? floor(max(tRel, 0.0) / per) : 0.0;
  float tb = aTime.x + cyc * per;
  float tau = max(uTime - tb, 0.0);
  float life = max(aTime.y, 0.01);
  float live = step(0.0, tRel) * step(tau, life) * step(tb, aTime.w);
  float a = clamp(tau / life, 0.0, 1.0);
  float seed = aLook.x + cyc * 0.618;
  vec3 jit = vec3(hash11(seed * 91.7 + 1.3), hash11(seed * 57.3 + 4.1), hash11(seed * 33.1 + 7.7)) - 0.5;
  vec3 vel = aVel.xyz + jit * (length(aVel.xyz) * 0.6 * step(0.0001, per));
  float kd = max(aShape.z, 0.02);
  float dr = (1.0 - exp(-kd * tau)) / kd;
  vec3 wind = vec3(uWind.x, 0.0, uWind.y) * aColB.a;
  vec3 pos = aOrigin + (vel - wind) * dr + wind * tau;
  pos.y += aShape.w * (tau - dr);
  float mAmp = aMisc.z * min(tau, 7.0);
  pos += vec3(sin(seed * 12.9 + tau * 0.61), 0.5 * sin(seed * 7.1 + tau * 0.47), cos(seed * 9.7 + tau * 0.53)) * mAmp;
  float size = mix(aShape.x, aShape.y, pow(a, 0.62));
  pos.y = max(pos.y, size * 0.18);
  float pulse = 0.62 + 0.38 * sin(tb * 2.3 + seed) * sin(tb * 0.83 + 1.7);
  float ventK = mix(1.0, uVent * pulse, aMisc.y);
  float fin = smoothstep(0.0, max(aLook.z, 0.001), a);
  float fout = 1.0 - smoothstep(aLook.w, 1.0, a);
  vec4 wc = modelMatrix * vec4(pos, 1.0);
  vec4 mvc = viewMatrix * wc;
  // a puff the camera is about to enter melts away instead of filling the frame
  float nearK = smoothstep(0.35, 1.3, -mvc.z / max(size, 0.01));
  float alpha = aLook.y * fin * fout * ventK * nearK * live;
  float rot = seed * 6.28318 + tau * (hash11(seed * 3.3 + 0.7) - 0.5) * 0.35;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 corner = position.xy;
  vUv = vec2(corner.x * cs - corner.y * sn, corner.x * sn + corner.y * cs);
  vDisk = corner;
  vec2 off = corner * (size * 0.5 * step(0.002, alpha));
  vec4 mv = mvc;
  mv.xy += off;
  vCol = vec4(mix(aColA.rgb, aColB.rgb, smoothstep(0.0, 0.3, a)), alpha);
  vPar = vec4(a, seed, aMisc.x, aColA.a * exp(-3.0 * tau));
  vSunV = (viewMatrix * vec4(uSunDir, 0.0)).xyz;
  vUpV = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  vec3 toF = (viewMatrix * vec4(uFlamePos, 1.0)).xyz - mvc.xyz;
  float dF2 = dot(toF, toF);
  vFlameV = vec4(toF / sqrt(dF2 + 0.0001), uFlameI * aMisc.w * 6000.0 / (dF2 + 625.0));
  vEnv = vec3(fogFactor(length(mvc.xyz)), wc.y + viewMatrix[1][0] * off.x + viewMatrix[1][1] * off.y, aVel.w);
  gl_Position = projectionMatrix * mv;
}
`;

  const PART_FS = /* glsl */`
uniform sampler2D uNoise;
uniform vec3 uSkyColor;
uniform vec3 uSunColor;
uniform vec3 uGroundColor;
varying vec2 vUv;
varying vec2 vDisk;
varying vec4 vCol;
varying vec4 vPar;
varying vec3 vSunV;
varying vec3 vUpV;
varying vec4 vFlameV;
varying vec3 vEnv;
${FOG}
void main() {
  float a = vPar.x;
  float seed = vPar.y;
  // fetch first, branch afterwards (keeps the texture derivatives well defined)
  vec2 q = vUv * 0.22 + vec2(fract(seed * 0.731), fract(seed * 0.419));
  float n1 = texture2D(uNoise, q).r;
  float n2 = texture2D(uNoise, q * 2.9 + vec2(0.0, 0.35 * a)).g;
  float r2 = dot(vDisk, vDisk);
  if (r2 > 1.0 || vCol.a < 0.002) discard;
  float n = 0.62 * n1 + 0.38 * n2;
  // noise-eroded puff: solid in the middle, ragged at the rim, wispier with age
  float body = pow(max(1.0 - r2, 0.0), 1.2);
  float dens = body * (0.30 + 1.25 * n) - (vPar.z + 0.5 * a * a);
  // Thin smoke and haze (vEnv.z = 1) must not have that solid middle: a lone, faint puff with a
  // plateau reads as a flat disc. It gets a bell-shaped veil instead, mottled by the same noise.
  float veil = smoothstep(0.0, 1.0, body * (0.40 + 1.20 * n) - 0.5 * (vPar.z + 0.5 * a * a));
  float alpha = mix(smoothstep(0.0, 0.42, dens), veil, vEnv.z) * vCol.a;
  alpha *= smoothstep(-0.5, 3.0, vEnv.y);                     // soft contact with the ground
  // lighting on a fake sphere normal: sky from above, a little veiled sun, the flame
  vec3 nrm = normalize(vec3(vDisk * 0.95, sqrt(max(1.0 - r2, 0.0)) + 0.3));
  float upK = 0.5 + 0.5 * dot(nrm, normalize(vUpV));
  vec3 lightSum = uSkyColor * mix(0.58, 1.0, upK) + uGroundColor * (0.8 * (1.0 - upK));
  lightSum += uSunColor * (0.5 + 0.5 * dot(nrm, normalize(vSunV)));
  // (vFlameV.xyz is constant over the quad and already unit length, or shorter within a centimetre of
  // the flame point: normalising it again could only turn a zero vector into NaN)
  float fl = vFlameV.w * (0.35 + 0.65 * clamp(0.5 + 0.5 * dot(nrm, vFlameV.xyz), 0.0, 1.0));
  lightSum += vec3(1.0, 0.42, 0.20) * fl;
  float occ = mix(0.74, 1.06, n2) * mix(0.82, 1.0, smoothstep(0.0, 0.6, dens));
  vec3 col = vCol.rgb * lightSum * occ + vec3(1.0, 0.30, 0.06) * vPar.w;
  col = mix(col, uFogColor, vEnv.x);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

  // ── Animation lookups (the host's hand-authored path), with safe fallbacks ──
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vE = new THREE.Vector3();
  const vD = new THREE.Vector3();
  const restEngine = new THREE.Vector3(HOME.x, HOME.y + ENGINE_Y, HOME.z);
  const isFinite3 = (v) => v.x === v.x && v.y === v.y && v.z === v.z;

  function enginePosAt(t, out) {
    if (choreo && typeof choreo.enginePos === 'function') {
      const r = choreo.enginePos(t, out);
      if (r && r !== out && typeof r.x === 'number') out.copy(r);
      if (isFinite3(out)) return out;
    }
    return out.copy(restEngine);
  }
  function exhaustDirAt(t, out) {
    if (choreo && typeof choreo.exhaustDir === 'function') {
      const r = choreo.exhaustDir(t, out);
      if (r && r !== out && typeof r.x === 'number') out.copy(r);
      if (isFinite3(out) && out.lengthSq() > 1e-8) return out.normalize();
    }
    return out.set(0, -1, 0);
  }
  function meanThrottleAt(t) {
    if (choreo && typeof choreo.sample === 'function') {
      try {
        const s = choreo.sample(t);
        const th = s && s.throttle;
        if (th) return sat((num(th[0], 0) + num(th[1], 0) + num(th[2], 0)) / 3);
      } catch (err) { /* fall through to the timeline constants */ }
    }
    return t >= T.IGNITE && t <= T.CUTOFF ? 1 : 0;
  }

  // ── Particle table (built once; nothing is stepped afterwards) ─────────────
  function buildParticleGeometry() {
    const rnd = ctx.rng(51507);
    const sym = () => rnd() * 2 - 1;
    const wind = C.WIND;
    const list = [];
    function add(p) {
      // Representative depth at mid-life, for a fixed back-to-front instance
      // order as seen by the photographer (who looks toward -Z).
      const k = Math.max(p.drag, 0.02);
      const half = p.life * 0.5;
      const dr = (1 - Math.exp(-k * half)) / k;
      p.sortZ = p.o[2] + (p.v[2] - wind.z * p.windK) * dr + wind.z * p.windK * half;
      list.push(p);
    }

    // b) start-up puffs: left where each engine lit, orange-lit, then grey-brown
    const nPuff = low ? 4 : 7;
    for (let e = 0; e < 3; e++) {
      const ts = T.IGNITE + e * T.ENGINE_STAGGER;
      for (let i = 0; i < nPuff; i++) {
        const tb = ts + 0.06 + 0.58 * T.STARTUP_DUR * (i + rnd()) / nPuff;
        enginePosAt(tb, vA);
        exhaustDirAt(tb, vB);
        const push = 3 + 10 * rnd();
        const sp = 7 + 12 * rnd();
        add({
          o: [vA.x + vB.x * push + 3 * sym(), vA.y + vB.y * push + 3 * sym(), vA.z + vB.z * push + 3 * sym()],
          v: [vB.x * sp + 4 * sym(), vB.y * sp + 4 * sym(), vB.z * sp + 4 * sym()],
          t0: tb, life: 5.6 + 1.0 * rnd(), period: 0, tEnd: 1e6,
          s0: 7 + 3 * rnd(), s1: 34 + 10 * rnd(), drag: 1.3, buoy: 0.6,
          seed: 10 * rnd(), alpha: 0.18 + 0.06 * rnd(), fin: 0.04, fout: 0.25,
          ero: 0.06 + 0.06 * rnd(), vent: 0, meander: 0.5, flameK: 0.8,
          cA: [0.95, 0.52, 0.24], em: 2.6, cB: [0.40, 0.35, 0.31], windK: 1, soft: 1,
        });
      }
    }

    // c) exhaust haze: born 20-60 m down the exhaust, 6 m -> 35 m over 5 s, barely there
    const nHaze = low ? 80 : 160;
    for (let i = 0; i < nHaze; i++) {
      const tb = T.IGNITE + (T.CUTOFF - T.IGNITE) * (i + rnd()) / nHaze;
      enginePosAt(tb, vA);
      exhaustDirAt(tb, vB);
      const burn = sstep(0.0, 0.25, meanThrottleAt(tb));
      const push = 20 + 40 * rnd();
      const sp = 10 + 22 * rnd();
      const p = {
        o: [vA.x + vB.x * push + 2.5 * sym(), vA.y + vB.y * push + 2.5 * sym(), vA.z + vB.z * push + 2.5 * sym()],
        v: [vB.x * sp + 3 * sym(), vB.y * sp + 3 * sym(), vB.z * sp + 3 * sym()],
        t0: tb, life: 4.6 + 0.9 * rnd(), period: 0, tEnd: 1e6,
        s0: 5.5 + 1.5 * rnd(), s1: 31 + 8 * rnd(), drag: 0.9, buoy: 0.4,
        seed: 10 * rnd(), alpha: (0.085 + 0.03 * rnd()) * burn * HAZE, fin: 0.08, fout: 0.3,
        ero: 0.05 + 0.05 * rnd(), vent: 0, meander: 0.45, flameK: 1.0,
        cA: [0.93, 0.80, 0.68], em: 0.3, cB: [0.64, 0.64, 0.66], windK: 1, soft: 1,
      };
      if (burn > 0.02) add(p);
    }

    // d) pad cloud: steam and dust rolling out from the launch mount
    const nPad = low ? 150 : 300;
    const tA = PAD ? PAD.from : T.CATCH - 7.0;
    const tB = PAD ? PAD.to : T.CUTOFF + 0.5;
    for (let i = 0; i < nPad; i++) {
      const x = Math.pow((i + rnd()) / nPad, PAD ? 1.3 : 0.55);  // births crowd toward the catch (or the start of a launch)
      const tb = tA + (tB - tA) * x;
      const strength = PAD ? PAD.power * (1 - 0.5 * x) : 0.35 + 0.65 * x;
      const az = rnd() * Math.PI * 2;
      const finger = 0.72 + 0.56 * (0.5 + 0.5 * Math.sin(az * 3.0 + 1.3)) * (0.6 + 0.4 * rnd());
      const fromTop = rnd() < 0.22;                              // some of it spills off the mount's deck
      const r0 = M.radius * (0.55 + 0.6 * rnd());
      const sp = (26 + 34 * rnd()) * strength * finger;
      const ca = Math.cos(az), sa = Math.sin(az);
      add({
        o: [M.x + ca * r0, fromTop ? M.topY * (0.75 + 0.3 * rnd()) : 1.5 + 4 * rnd(), M.z + sa * r0],
        v: [ca * sp, fromTop ? -2 + 5 * rnd() : 1.5 + 5 * rnd(), sa * sp],
        t0: tb, life: 11 + 4.5 * rnd() + 1.5 * x, period: 0, tEnd: 1e6,
        s0: 7 + 5 * rnd(), s1: (28 + 22 * rnd()) * (0.75 + 0.25 * strength),
        drag: 0.5 + 0.25 * rnd(), buoy: 0.5 + 1.0 * rnd(),
        seed: 10 * rnd(), alpha: (PAD ? 1.25 : 1) * (0.15 + 0.12 * rnd()) * Math.sqrt(strength), fin: 0.05, fout: 0.35,
        ero: 0.05 + 0.08 * rnd(), vent: 0, meander: 0.7, flameK: 1.0,
        cA: [0.74, 0.68, 0.60], em: 0, cB: [0.82, 0.83, 0.84], windK: 1, soft: 0,
      });
    }

    // e) venting after the catch: looping emitters on the tower side of the hull.
    //    The "albedo" is above 1 on purpose: dense cold vapour reads whiter than
    //    the overcast behind it (see the last exposure of the photograph).
    const VAPOUR_A = [1.30, 1.31, 1.32];
    const VAPOUR_B = [1.18, 1.20, 1.22];
    const tv = T.CATCH + 0.8;
    const nV1 = low ? 48 : 96;
    const nV2 = low ? 24 : 48;
    for (let i = 0; i < nV1; i++) {                               // about 6 m below the lift pins
      const period = 4.4 * (0.88 + 0.24 * rnd());
      add({
        o: [HOME.x + VENTS[0][0] + 0.5 * sym(), HOME.y + VENTS[0][1] + 0.7 * sym(), HOME.z + VENTS[0][2] + 1.3 * sym()],
        v: [-9 - 4 * rnd(), -0.6 + 0.9 * sym(), 1.8 * sym()],
        t0: tv + period * (i + rnd()) / nV1, life: period * 0.98, period, tEnd: 1e6,
        s0: 1.4 + 0.6 * rnd(), s1: 9 + 4 * rnd(), drag: 1.15, buoy: -1.1 - 0.5 * rnd(),
        seed: 10 * rnd(), alpha: 0.16 + 0.06 * rnd(), fin: 0.04, fout: 0.25,
        ero: 0.16 + 0.12 * rnd(), vent: 1, meander: 0.35, flameK: 0.6,
        cA: VAPOUR_A, em: 0, cB: VAPOUR_B, windK: 1, soft: 0,
      });
    }
    for (let i = 0; i < nV2; i++) {                               // near the tail
      const period = 3.8 * (0.88 + 0.24 * rnd());
      add({
        o: [HOME.x + VENTS[1][0] + 0.5 * sym(), HOME.y + VENTS[1][1] + 1.0 * sym(), HOME.z + VENTS[1][2] + 0.8 * sym()],
        v: [-4.5 - 3 * rnd(), -4.0 - 2.5 * rnd(), 2.5 + 2 * sym()],
        t0: tv + 0.6 + period * (i + rnd()) / nV2, life: period * 0.98, period, tEnd: 1e6,
        s0: 1.1 + 0.5 * rnd(), s1: 7 + 3.5 * rnd(), drag: 1.3, buoy: -0.9 - 0.4 * rnd(),
        seed: 10 * rnd(), alpha: 0.30 + 0.10 * rnd(), fin: 0.05, fout: 0.25,
        ero: 0.16 + 0.12 * rnd(), vent: 1, meander: 0.3, flameK: 0.6,
        cA: VAPOUR_A, em: 0, cB: VAPOUR_B, windK: 1, soft: 0,
      });
    }

    list.sort((p, q) => p.sortZ - q.sortZ);
    const n = list.length;
    const aOrigin = new Float32Array(n * 3);
    const aVel = new Float32Array(n * 4);
    const aTime = new Float32Array(n * 4);
    const aShape = new Float32Array(n * 4);
    const aLook = new Float32Array(n * 4);
    const aMisc = new Float32Array(n * 4);
    const aColA = new Float32Array(n * 4);
    const aColB = new Float32Array(n * 4);
    let tFirst = Infinity;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      aOrigin.set(p.o, i * 3);
      aVel.set([p.v[0], p.v[1], p.v[2], p.soft ? 1 : 0], i * 4);
      aTime.set([p.t0, p.life, p.period, p.tEnd], i * 4);
      aShape.set([p.s0, p.s1, p.drag, p.buoy], i * 4);
      aLook.set([p.seed, p.alpha, p.fin, p.fout], i * 4);
      aMisc.set([p.ero, p.vent, p.meander, p.flameK], i * 4);
      aColA.set([p.cA[0], p.cA[1], p.cA[2], p.em], i * 4);
      aColB.set([p.cB[0], p.cB[1], p.cB[2], p.windK], i * 4);
      if (p.t0 < tFirst) tFirst = p.t0;
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
    g.setAttribute('aVel', new THREE.InstancedBufferAttribute(aVel, 4));
    g.setAttribute('aTime', new THREE.InstancedBufferAttribute(aTime, 4));
    g.setAttribute('aShape', new THREE.InstancedBufferAttribute(aShape, 4));
    g.setAttribute('aLook', new THREE.InstancedBufferAttribute(aLook, 4));
    g.setAttribute('aMisc', new THREE.InstancedBufferAttribute(aMisc, 4));
    g.setAttribute('aColA', new THREE.InstancedBufferAttribute(aColA, 4));
    g.setAttribute('aColB', new THREE.InstancedBufferAttribute(aColB, 4));
    g.instanceCount = n;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(M.x, 80, M.z), 6000);
    return { geometry: g, tFirst: n > 0 ? tFirst : 0, count: n };
  }

  const uFlamePos = { value: restEngine.clone() };
  const uFlameI = { value: 0 };
  const uVent = { value: 0 };

  const partTable = buildParticleGeometry();
  const particles = new THREE.Mesh(partTable.geometry, new THREE.ShaderMaterial(Object.assign({
    name: 'fxParticles',
    uniforms: {
      ...ctx.shared,
      uNoise: { value: getNoiseTexture() },
      uWind: { value: new THREE.Vector2(C.WIND.x, C.WIND.z) },
      uFlamePos,
      uFlameI,
      uVent,
    },
    vertexShader: PART_VS,
    fragmentShader: PART_FS,
  }, BLEND_PREMULT)));
  particles.name = 'fxParticles';
  particles.frustumCulled = false;
  particles.renderOrder = TUNE.renderOrderSmoke;
  particles.visible = false;

  // a) engine light. It stays in the scene at intensity 0 when the engines are
  //    off: toggling a light's visibility would recompile every lit material.
  const light = opts.light || new THREE.PointLight(0xffb38a, 0, 900, 2);
  light.name = 'fxEngineLight';
  light.castShadow = false;
  light.position.copy(restEngine);

  const world = new THREE.Group();
  world.name = 'fxWorld';
  world.add(particles);
  if (!opts.light) world.add(light);
  world.userData.engineLightPeak = TUNE.engineLightPeak;   // the host may retune this number at any time

  const flareEnv = (p) => (p > 0.0005 && p < 0.9995 ? sstep(0.0, 0.12, p) * (1 - sstep(0.4, 0.95, p)) : 0);

  // update(state): everything below is a pure function of state.t / state.pose.
  function update(state) {
    const t = num(state && state.t, num(ctx.uTime && ctx.uTime.value, 0));
    const pose = state && state.pose;
    const th = pose && pose.throttle;
    const su = pose && pose.startup;
    const thr = th ? (sat(th[0]) + sat(th[1]) + sat(th[2])) / 3 : 0;
    const flareAmt = su ? (flareEnv(su[0]) + flareEnv(su[1]) + flareEnv(su[2])) / 3 : 0;

    enginePosAt(t, vE);
    exhaustDirAt(t, vD);
    const len = PLUME_MAX * Math.pow(thr, 0.8);

    // engine light: follows the engine cluster, standing off down the flame at
    // its bright middle (a point light sitting in the engine bay would only
    // burn out the tail), with intensity proportional to the mean throttle
    const flick = 1 + 0.05 * Math.sin(61.3 * t) * Math.sin(23.7 * t + 1.1) + 0.025 * Math.sin(147.1 * t + 0.4);
    const peak = num(world.userData.engineLightPeak, TUNE.engineLightPeak);
    light.position.copy(vE).addScaledVector(vD, 6 + 0.3 * len);
    light.intensity = Math.max(0, peak * (thr + 0.3 * flareAmt) * flick);

    // warm light on the smoke comes from the middle of the flame
    uFlamePos.value.copy(vE).addScaledVector(vD, 2 + 0.4 * len);
    uFlameI.value = (0.35 + 0.65 * thr) * sstep(0.0, 0.12, thr) + 0.5 * flareAmt;

    // venting amount (0..1): the host's pose value, else its timeline ramp
    uVent.value = pose && typeof pose.vent === 'number' && pose.vent === pose.vent
      ? sat(pose.vent)
      : sstep(T.CATCH + 0.8, T.CATCH + 2.3, t);

    particles.visible = partTable.count > 0 && t >= partTable.tFirst - 0.05;
  }

  // while another vehicle has the stage: its own effects drive the shared light
  function hide() { particles.visible = false; }

  return { world, light, createPlume, update, hide };
}
