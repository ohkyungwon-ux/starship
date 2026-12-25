// ─────────────────────────────────────────────────────────────────────────────
// 20_ground.js — terrain and the photographer's foreground grass.
//
//   createGround(ctx) -> { group, update(state) }
//
// 1) Terrain: ONE flat mesh (120 km square, y = 0) whose ShaderMaterial paints
//    the whole coastal marsh from world XZ: sea, surf, beach, dune line,
//    ridge-and-swale striations, mottled inland marsh with ponds and tidal
//    creeks, the graded clearings and the access road.
//    Anti-aliasing: the large structural patterns are hash noise, band-limited
//    against the pixel footprint (fwidth of each pattern coordinate); all
//    fine detail comes from one small tiled noise texture sampled with explicit
//    gradients, so the GPU's mip-mapping and anisotropic filtering keep the
//    plane clean from 2 m above the ground as well as from the air.
// 2) Grass: one InstancedMesh of camera-facing clump cards in a wedge in front
//    of the photographer's camera (C.PHOTO_CAM), with a procedural blade atlas.
//    Its tones were matched row by row against the bottom band of the photo.
//
// Nothing here is simulated; the only motion (surf, swell, wind sway) is a pure
// function of ctx.uTime.
//
// For the integrator:
//   - 2 draw calls, about 36.5 k triangles; two small DataTextures built once.
//   - The grass material uses alpha-to-coverage (the scene target is 4x MSAA),
//     so it writes its coverage to the alpha channel of the HDR target: the
//     post pass must not forward that alpha to the canvas.
//   - The terrain carries a small positive polygonOffset so that coplanar
//     slabs / decals of other modules win the depth test without z-fighting.
//   - The cards fold away beyond about 1 km from the active camera and when
//     looked at from steeply above, where upright billboards stop reading.
// ─────────────────────────────────────────────────────────────────────────────
function createGround(ctx) {
  const THREE = ctx.THREE;
  const C = ctx.C;
  const low = !!(ctx.quality && ctx.quality.tier === 'low');
  const cache = ctx.cache || {};

  // GLSL float literal (negative values are parenthesised so "a - -1.0" can never become "a --1.0").
  const fl = (v) => {
    let s = String(+v);
    if (!/[.eE]/.test(s)) s += '.0';
    return v < 0 ? '(' + s + ')' : s;
  };

  const SL = C.COAST.slope;
  const INV = 1 / Math.hypot(1, SL);
  const windLen = Math.hypot(C.WIND.x, C.WIND.z) || 1;
  const WX = C.WIND.x / windLen;
  const WZ = C.WIND.z / windLen;
  // Small integer rotation (a, b) closest to the wind direction: the streak channel of the detail tile runs downwind,
  // and an integer matrix keeps the tile seamless when world coordinates are wrapped for precision.
  let WA = 1;
  let WB = 0;
  {
    let best = -1;
    for (let a = 0; a <= 4; a++) {
      for (let b = -4; b <= 4; b++) {
        if (a === 0 && b <= 0) continue;
        const score = Math.abs(a * WX + b * WZ) / Math.hypot(a, b) - 0.002 * Math.hypot(a, b);
        if (score > best) { best = score; WA = a; WB = b; }
      }
    }
  }

  // The grass wedge in front of the photographer (also drives the "meadow" patch of the terrain shader).
  // The photo itself is a 2:3 portrait, but the photographer's rig keeps the vertical field of view in landscape
  // windows, so the wedge is planted wide enough for a frame of about 2.1 : 1 (a half-angle of 35 degrees).
  const WEDGE = { near: 25, far: 420, halfNear: 25, halfFar: 294 };
  const MEADOW = { x: C.PHOTO_CAM.x, z: C.PHOTO_CAM.z - 250, rx: 430, rz: 350 };
  const ROAD_X0 = -6000;
  const ROAD_X1 = 40;
  let maxAniso = 1;
  try { maxAniso = ctx.renderer.capabilities.getMaxAnisotropy() || 1; } catch (e) { maxAniso = 1; }

  // ───────────────────────────── detail noise tile ─────────────────────────────
  // 256 x 256, seamless, four independent gradient-noise channels, each normalised to mean 0.5 / sigma 0.17.
  // Every channel is band-pass (nothing coarser than 8 cells per tile), so a tile that shrinks to a few pixels
  // filters to a flat mean and its repetition can never show:
  //   R: fbm, 8..64 cells across the tile     G: fbm, 12..48 cells
  //   B: fine grain (32, 64 cells)            A: streaks, long axis along u (8 x 64 and 16 x 64 cells)
  function buildNoiseTile() {
    const N = 256;
    const SPEC = [
      [[8, 8, 0.6], [16, 16, 1], [32, 32, 0.7], [64, 64, 0.4]],
      [[12, 12, 0.8], [24, 24, 1], [48, 48, 0.6]],
      [[32, 32, 1], [64, 64, 0.7]],
      [[8, 64, 1], [16, 64, 0.6]],
    ];
    const data = new Uint8Array(N * N * 4);
    const rnd = ctx.rng(4711);
    const acc = new Float32Array(N * N);
    for (let c = 0; c < 4; c++) {
      acc.fill(0);
      for (const [px, py, amp] of SPEC[c]) {
        const gx = new Float32Array(px * py);
        const gy = new Float32Array(px * py);
        for (let i = 0; i < px * py; i++) { const a = rnd() * Math.PI * 2; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
        for (let y = 0; y < N; y++) {
          const v = ((y + 0.5) / N) * py;
          const iy = Math.floor(v);
          const fy = v - iy;
          const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
          const r0 = (iy % py) * px;
          const r1 = ((iy + 1) % py) * px;
          for (let x = 0; x < N; x++) {
            const u = ((x + 0.5) / N) * px;
            const ix = Math.floor(u);
            const fx = u - ix;
            const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
            const c0 = ix % px;
            const c1 = (ix + 1) % px;
            const n00 = gx[r0 + c0] * fx + gy[r0 + c0] * fy;
            const n10 = gx[r0 + c1] * (fx - 1) + gy[r0 + c1] * fy;
            const n01 = gx[r1 + c0] * fx + gy[r1 + c0] * (fy - 1);
            const n11 = gx[r1 + c1] * (fx - 1) + gy[r1 + c1] * (fy - 1);
            acc[y * N + x] += amp * (n00 + (n10 - n00) * ux + (n01 - n00) * uy + (n00 - n10 - n01 + n11) * ux * uy);
          }
        }
      }
      let mean = 0;
      for (let i = 0; i < N * N; i++) mean += acc[i];
      mean /= N * N;
      let vari = 0;
      for (let i = 0; i < N * N; i++) vari += (acc[i] - mean) * (acc[i] - mean);
      const k = 0.17 / Math.sqrt(vari / (N * N) || 1);
      for (let i = 0; i < N * N; i++) data[i * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + (acc[i] - mean) * k)));
    }
    const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.name = 'GroundNoiseTile';
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = Math.max(1, Math.min(low ? 8 : 16, maxAniso));
    tex.colorSpace = THREE.NoColorSpace;      // data, not colour
    tex.needsUpdate = true;
    return tex;
  }

  // ───────────────────────────── terrain shader ─────────────────────────────
  const O3 = low ? 2 : 3;
  const O5 = low ? 4 : 5;

  const clearingCode = C.CLEARINGS.map((c) =>
    `  clr = max(clr, 1.0 - smoothstep(-12.5, 12.5, (length((p - vec2(${fl(c.x)}, ${fl(c.z)})) / vec2(${fl(c.rx)}, ${fl(c.rz)})) - 1.0) * ${fl(0.5 * (c.rx + c.rz))} + en));`).join('\n');

  const terrainVertex = /* glsl */`
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

  const terrainFragment = /* glsl */`
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform sampler2D uNoiseTile;
varying vec3 vWorld;
${ctx.glsl.shadow}
${ctx.glsl.noise}
${ctx.glsl.fog}

const float X0 = ${fl(C.COAST.x0)};
const float SL = ${fl(SL)};
const float INV = ${fl(INV)};
const float ROAD_Z = ${fl(C.ROAD.z)};
const float ROAD_HW = ${fl(C.ROAD.halfWidth)};

// albedos (linear)
const vec3 C_VEG = vec3(0.105, 0.112, 0.062);      // olive marsh vegetation
const vec3 C_VEGD = vec3(0.074, 0.082, 0.048);     // dense dark scrub
const vec3 C_VEGY = vec3(0.158, 0.156, 0.080);     // low yellow-green marsh
const vec3 C_VEGT = vec3(0.200, 0.180, 0.110);     // dry tan grass
const vec3 C_MUD = vec3(0.200, 0.180, 0.150);      // tidal mud
const vec3 C_MUDW = vec3(0.140, 0.127, 0.105);     // wet mud
const vec3 C_FLAT = vec3(0.215, 0.222, 0.178);     // algal flat
const vec3 C_SALT = vec3(0.262, 0.238, 0.198);     // dry salt flat
const vec3 C_WAT = vec3(0.085, 0.082, 0.062);      // standing water, a touch browner than the sea
const vec3 C_SAND = vec3(0.420, 0.380, 0.300);
const vec3 C_SANDW = vec3(0.255, 0.230, 0.185);
const vec3 C_GRAV = vec3(0.360, 0.330, 0.280);
const vec3 C_ASPH = vec3(0.090, 0.090, 0.092);
const vec3 C_SEA0 = vec3(0.082, 0.090, 0.074);
const vec3 C_SEA1 = vec3(0.050, 0.065, 0.066);
const vec3 C_FOAM = vec3(0.780, 0.800, 0.800);

// 1 while a noise cell is larger than the pixel footprint, 0 once a pixel spans a whole cell
float gKeep(float fw) { return 1.0 - smoothstep(0.35, 1.0, fw); }
float gStep(float edge, float x, float w) { return smoothstep(edge - w, edge + w, x); }
// box-filtered indicator of lo < x < hi for a pixel of width fw
float gBand(float x, float lo, float hi, float fw) {
  float w = max(fw, 0.001);
  return max(min(x + 0.5 * w, hi) - max(x - 0.5 * w, lo), 0.0) / w;
}
float gN1(float x) {
  float i = floor(x);
  float f = x - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}
float gN1f(float x, float fw) {
  float k = gKeep(fw);
  if (k <= 0.0) return 0.5;
  return mix(0.5, gN1(x), k);
}
float gVn(vec2 p, float fw) {
  float k = gKeep(fw);
  if (k <= 0.0) return 0.5;
  return mix(0.5, vnoise(p), k);
}
vec2 gN2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash22(i), hash22(i + vec2(1.0, 0.0)), u.x),
             mix(hash22(i + vec2(0.0, 1.0)), hash22(i + vec2(1.0, 1.0)), u.x), u.y);
}
// band-limited fbm: octaves finer than the pixel footprint fade to their mean (0.5)
float gFbm(vec2 p, float fw, int oct) {
  float a = 0.5;
  float s = 0.0;
  float tot = 0.0;
  for (int i = 0; i < 5; i++) {
    if (i >= oct) break;
    float k = gKeep(fw);
    if (k > 0.0) s += a * mix(0.5, vnoise(p), k);
    else s += 0.5 * a;
    tot += a;
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    fw *= 2.0;
    a *= 0.5;
  }
  return s / tot;
}
vec2 gFbm2(vec2 p, float fw) {
  float a = 0.5;
  vec2 s = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    float k = gKeep(fw);
    if (k > 0.0) s += a * mix(vec2(0.5), gN2(p), k);
    else s += vec2(0.5 * a);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    fw *= 2.0;
    a *= 0.5;
  }
  return s / 0.875;
}
// ridge-and-swale profile. q.x runs across the striations (cells), q.y along them (rows). Each row carries its own
// 1-D profile; neighbouring rows cross-fade over a short zone, which is where ridges pinch out and new ones begin.
float gRidge(vec2 q, float fw, float fine) {
  float k = gKeep(fw);
  if (k <= 0.0) return 0.5;
  float r = floor(q.y);
  float t = smoothstep(0.32, 0.68, q.y - r);
  float o0 = hash11(r) * 289.0;
  float o1 = hash11(r + 1.0) * 289.0;
  float a = mix(gN1(q.x + o0), gN1(q.x + o1), t) - 0.5;
  float b = 0.0;
  float k2 = gKeep(fw * 2.7);
  if (k2 > 0.0) b = (mix(gN1(q.x * 2.7 + o0 * 3.1 + 40.0), gN1(q.x * 2.7 + o1 * 3.1 + 40.0), t) - 0.5) * k2;
  return 0.5 + k * (a + fine * b) / (1.0 + 0.6 * fine);
}
// random soft-edged blocks (graded lots): value noise whose transitions are squeezed to 'e' cells around the cell borders
float gBlocks(vec2 q, float e) {
  vec2 i = floor(q);
  vec2 f = q - i;
  float ux = smoothstep(0.5 - e, 0.5 + e, f.x);
  float uy = smoothstep(0.5 - e, 0.5 + e, f.y);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), ux), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), ux), uy);
}
// approximate signed distance (m) to a meandering centre line  y = c + a1 sin(x / l1 + f1) + a2 sin(x / l2 + f2)
float gChan(vec2 q, float c, float a1, float l1, float f1, float a2, float l2, float f2) {
  float y = c + a1 * sin(q.x / l1 + f1) + a2 * sin(q.x / l2 + f2);
  float dy = a1 / l1 * cos(q.x / l1 + f1) + a2 / l2 * cos(q.x / l2 + f2);
  return (q.y - y) / sqrt(1.0 + dy * dy);
}
// Tiled detail noise, signed (sigma about 0.17). uv = [[a, b], [-b, a]] * p / per: an integer matrix, so wrapping the
// world position at 'per' is seamless; explicit gradients keep the mip / anisotropic filtering exact across the wrap.
vec4 gTile(vec2 p, vec2 dpx, vec2 dpy, vec2 ab, float per) {
  vec2 pw = mod(p, per);
  vec2 q = vec2(ab.x * pw.x + ab.y * pw.y, ab.x * pw.y - ab.y * pw.x) / per;
  vec2 gx = vec2(ab.x * dpx.x + ab.y * dpx.y, ab.x * dpx.y - ab.y * dpx.x) / per;
  vec2 gy = vec2(ab.x * dpy.x + ab.y * dpy.y, ab.x * dpy.y - ab.y * dpy.x) / per;
  return textureGrad(uNoiseTile, q, gx, gy) - 0.5;
}

void main() {
  vec3 wp = vWorld;
  vec2 p = wp.xz;
  vec3 toCam = cameraPosition - wp;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);
  float vy = clamp(V.y, 0.0, 1.0);

  // -- screen-space derivatives: every one is taken here, before any branching --
  vec2 dpx = dFdx(p);
  vec2 dpy = dFdy(p);
  float fp = max(length(dpx), length(dpy));              // pixel footprint on the ground, major axis (m)
  float fpe = max(fp / 16.0, min(length(dpx), length(dpy)));   // what is left after 16x anisotropic filtering
  float fwZ = abs(dpx.y) + abs(dpy.y);
  float along = (p.y + SL * p.x) * INV;                  // metres along the shore
  float across = (p.x - X0 - SL * p.y) * INV;            // metres seaward of the mean shoreline
  float fwAl = (abs(dpx.y + SL * dpx.x) + abs(dpy.y + SL * dpy.x)) * INV;
  float wob = (gN1f(along / 640.0 + 3.7, fwAl / 640.0) - 0.5) * 80.0
            + (gN1f(along / 150.0 + 11.3, fwAl / 150.0) - 0.5) * 14.0;
  float d = across - wob;                                // signed distance to the mean waterline (+ = sea)
  float fwD = fwidth(d);

  vec2 wr = gFbm2(p / 1250.0 + vec2(4.1, 9.3), fp / 1250.0);
  vec2 ls = mix(vec2(0.5), gN2(p / 900.0 + vec2(13.7, 2.2)), gKeep(fp / 900.0));
  float w2 = gVn(p / 240.0 + vec2(21.3, 5.9), fp / 240.0) - 0.5;
  float warp = (wr.x - 0.5) * 620.0;
  float u1 = d + warp + w2 * 90.0;                       // striation coordinate, family 1
  float u2 = 0.88 * d + 0.47 * along - 1.1 * warp + w2 * 90.0;   // family 2 crosses the first at a low angle
  float r1 = along + (ls.y - 0.5) * 700.0 - w2 * 160.0;  // row coordinates: where one set of ridges gives way to the next
  float r2 = along - 0.45 * d + (ls.y - 0.5) * 500.0 + w2 * 160.0;
  float fwU1 = fwidth(u1);
  float fwU2 = fwidth(u2);
  float fwR1 = fwidth(r1);
  float fwR2 = fwidth(r2);

  float cA = gChan(vec2(along, across), -1560.0, 150.0, 175.0, 0.6, 60.0, 61.0, 2.1);
  float cB = gChan(vec2(across, along), -700.0, 110.0, 150.0, 1.3, 45.0, 47.0, 0.4);
  float cC = gChan(vec2(across, along), 880.0, 95.0, 130.0, 4.0, 40.0, 53.0, 5.2);
  float fwA = fwidth(cA);
  float fwB = fwidth(cB);
  float fwC = fwidth(cC);

  // -- tiled detail noise (filtered by the GPU) --
  vec4 nA = gTile(p, dpx, dpy, vec2(4.0, 1.0), 2048.0);          // tile ~500 m: cells 62 .. 8 m
  vec4 nB = gTile(p, dpx, dpy, vec2(1.0, 2.0), 144.0);           // tile ~64 m: cells 8 .. 1 m
  vec4 nC = vec4(0.0);
  vec4 nD = vec4(0.0);
  float kC = 1.0 - smoothstep(1.1, 2.2, fpe);
  float kD = 1.0 - smoothstep(0.14, 0.28, fpe);
  if (kC > 0.0) nC = gTile(p, dpx, dpy, vec2(${fl(WA)}, ${fl(WB)}), ${fl(9 * Math.hypot(WA, WB))}) * kC;   // tile 9 m, u axis downwind
  if (kD > 0.0) nD = gTile(p, dpx, dpy, vec2(3.0, 2.0), 4.0) * kD;                                          // tile 1.1 m

  // -- regional fields --
  float reg = wr.y;
  float bw = 64.0 + 15.0 * (2.0 * gN1f(along / 380.0 + 5.2, fwAl / 380.0) - 1.0);   // beach width
  float dd = d + bw;                                     // > 0 on the beach, < 0 behind the dune toe
  vec2 mq = (p - vec2(${fl(MEADOW.x)}, ${fl(MEADOW.z)})) / vec2(${fl(MEADOW.rx)}, ${fl(MEADOW.rz)});
  float meadow = 1.0 - smoothstep(0.75, 1.15, length(mq) + w2 * 0.3);
  float lagoon = smoothstep(-760.0, -560.0, d) * (1.0 - smoothstep(-330.0, -230.0, d));
  float wet = max(lagoon * clamp(1.35 - 1.7 * reg, 0.0, 1.0), 0.25 * clamp(1.0 - 2.0 * reg, 0.0, 1.0));
  float inl = 1.0 - smoothstep(-1700.0, -1100.0, d + (ls.y - 0.5) * 500.0);
  // standing vegetation hides swales and pools at grazing angles
  float occ = smoothstep(0.010, 0.055, vy);
  float occBig = smoothstep(0.004, 0.022, vy);
  float rag = nB.r * 0.30 + nA.g * 0.22;                 // ragged-edge perturbation shared by the material boundaries

  // -- back-barrier marsh: ridge-and-swale striations, grading into mottled marsh and flats inland --
  float fine = 0.30 + 0.60 * smoothstep(0.35, 0.65, reg);
  float sel = gStep(0.5, ls.x, 0.03 + 1.5 * fp / 900.0);
  vec2 q1 = vec2(u1 / 27.0, r1 / 520.0 + 7.1);
  float f1 = max(fwU1 / 27.0, fwR1 / 190.0);
  vec2 q2 = vec2(u2 / 31.0, r2 / 560.0 + 3.3);
  float f2 = max(fwU2 / 31.0, fwR2 / 200.0);
  float v = 0.5;
  float fq = 1.0;
  if (sel <= 0.001) { v = gRidge(q1, f1, fine); fq = f1; }
  else if (sel >= 0.999) { v = gRidge(q2, f2, fine); fq = f2; }
  else { v = mix(gRidge(q1, f1, fine), gRidge(q2, f2, fine), sel); fq = mix(f1, f2, sel); }
  float tW = mix(0.27, 0.46, wet);                       // below: standing water
  float tM = mix(0.46, 0.62, wet);                       // below: tidal mud, above: vegetation
  if (inl > 0.001) {
    float vb = gFbm(p / 700.0 + vec2(8.3, 1.7), fp / 700.0, ${O5});
    vb = clamp((vb - 0.5) * 2.0 + 0.5, 0.0, 1.0);
    float tMi = 0.45 + (reg - 0.5) * 0.5;
    v = mix(v, vb, inl);
    fq = mix(fq, fp / 250.0, inl);
    tM = mix(tM, tMi, inl);
    tW = mix(tW, tMi - 0.33, inl);
  }
  float keep = gKeep(fq);
  v += rag;
  float ev = 0.012 + 0.8 * fq;
  float wV = mix(1.0 - smoothstep(0.125, 0.875, tM), gStep(tM, v, ev), keep);
  float wW = mix(smoothstep(0.125, 0.875, tW), 1.0 - gStep(tW, v, ev), keep);
  float wM = max(1.0 - wV - wW, 0.0);
  wW *= occ * (1.0 - meadow);
  wM *= occ * (1.0 - 0.94 * meadow);
  wV = 1.0 - wW - wM;

  float vtone = clamp(0.5 + 0.8 * nA.r + 0.5 * nB.g + 0.9 * (gVn(p / 160.0 + vec2(2.2, 7.9), fp / 160.0) - 0.5) + 0.5 * (reg - 0.5), 0.0, 1.0);
  vec3 cVeg = mix(C_VEGD, C_VEG, smoothstep(0.20, 0.55, vtone));
  cVeg = mix(cVeg, C_VEGY, smoothstep(0.55, 0.90, vtone) * 0.55);
  cVeg = mix(cVeg, C_VEGY, (1.0 - smoothstep(0.0, 0.09, v - tM)) * 0.5 * keep);                    // low marsh fringing the mud
  cVeg = mix(cVeg, C_VEGT, smoothstep(0.14, 0.32, v - tM) * keep * 0.30 * smoothstep(0.35, 0.70, ls.y));   // drier crests
  cVeg = mix(cVeg, vec3(0.225, 0.178, 0.095), clamp(0.70 * (1.0 - smoothstep(0.0, 0.07, vy)) + meadow * (0.12 + 0.9 * nA.g), 0.0, 0.8));   // dry tips seen edge-on
  float damp = 1.0 - smoothstep(tW, tM, v);              // 1 beside the water, 0 at the vegetation edge
  vec3 cFlat = mix(C_FLAT, C_SALT, smoothstep(0.40, 0.65, ls.x)) * (1.0 + 0.6 * nA.g + 0.4 * nB.g);
  vec3 cMud = mix(mix(C_MUD, C_MUDW, damp * 0.8) * (1.0 + 0.5 * nB.g + 0.4 * nA.b), cFlat, inl * 0.85);
  vec3 cWat = mix(C_WAT, cMud * 0.8, max(smoothstep(tW - 0.08, tW, v) * 0.6, inl * 0.7));     // paler shallows at the margins and over the flats

  vec3 alb = cVeg * wV + cMud * wM + cWat * wW;
  float refl = wW + wM * 0.22 * damp;                    // fraction of the surface that mirrors the sky
  float grass = wV;
  // Tall grass looked into at a shallow angle shows its shaded stems: dark close by, lit tips only far away.
  // Under the foreground cards the plane is that shaded floor; around them the meadow follows the same gradient,
  // so the planted wedge does not stand out against bare ground if a wider view ever shows its flanks.
  float wr0 = ${fl(C.PHOTO_CAM.z)} - p.y;
  float wedge = smoothstep(${fl(WEDGE.near - 12)}, ${fl(WEDGE.near + 4)}, wr0) * (1.0 - smoothstep(${fl(WEDGE.far - 170)}, ${fl(WEDGE.far + 10)}, wr0))
              * (1.0 - smoothstep(0.85, 1.15, abs(p.x - ${fl(C.PHOTO_CAM.x)}) / (${fl(WEDGE.halfNear)} + max(wr0 - ${fl(WEDGE.near)}, 0.0) * ${fl((WEDGE.halfFar - WEDGE.halfNear) / (WEDGE.far - WEDGE.near))})));
  alb *= 1.0 - 0.58 * max(wedge, 0.85 * meadow * smoothstep(0.004, 0.02, vy)) * (1.0 - smoothstep(0.03, 0.12, vy));

  // -- ponds and tidal creeks --
  float pn = gFbm(p / 310.0 + vec2(1.9, 6.4), fp / 310.0, ${O3}) + rag * 0.25;
  float tp = mix(0.84, 0.79, max(inl, 0.6 * lagoon));
  float ep = 0.010 + 1.2 * fp / 310.0;
  float kP = gKeep(fp / 120.0);
  float pond = mix(0.02, gStep(tp, pn, ep), kP);
  float pondMud = mix(0.04, gStep(tp - 0.03, pn + nA.r * 0.08, ep), kP);
  float hA = (6.0 + 13.0 * gN1f(along / 260.0 + 7.0, fwAl / 260.0)) * (1.0 + 1.4 * nA.g);
  float taper = smoothstep(-2500.0, -1500.0, across) * (1.0 - smoothstep(-420.0, -300.0, across));
  float hB = (3.0 + 8.0 * gN1f(across / 170.0 + 2.0, fp / 170.0)) * taper * (1.0 + 1.4 * nA.g);
  float hC = (3.0 + 7.0 * gN1f(across / 150.0 + 9.0, fp / 150.0)) * taper * (1.0 + 1.4 * nA.g);
  float jit = nB.r * 9.0 + nA.b * 8.0;                   // metres of bank raggedness
  float chan = max(gBand(cA + jit, -hA, hA, fwA), max(gBand(cB + jit, -hB, hB, fwB), gBand(cC + jit, -hC, hC, fwC)));
  float mj = jit + nA.r * 40.0;                          // the mud banks wander independently of the water
  float chanMud = max(gBand(cA + mj, -1.5 * hA - 4.0, 1.5 * hA + 4.0, fwA),
                  max(gBand(cB + mj, -1.6 * hB, 1.6 * hB, fwB), gBand(cC + mj, -1.6 * hC, 1.6 * hC, fwC)));
  float cutM = max(pondMud, chanMud) * occBig * (1.0 - meadow) * 0.8;
  float cutW = max(pond, chan) * occBig * (1.0 - meadow);
  alb = mix(alb, cMud, cutM);
  refl = mix(refl, 0.25, cutM);
  grass *= 1.0 - cutM;
  alb = mix(alb, mix(C_WAT, cMud * 0.8, 0.25), cutW);
  refl = mix(refl, 1.0, cutW);
  grass *= 1.0 - cutW;
  refl *= clamp(0.90 + 1.2 * nB.b + 0.8 * nA.b, 0.55, 1.0);      // wind-ruffled and weedy patches break the mirror

  // -- dune scrub behind the beach, then the beach itself --
  float wv = max(150.0 + 220.0 * (ls.y - 0.5), 60.0);
  float scrub = smoothstep(-wv - 80.0, -wv, dd + rag * 150.0);
  vec3 cScrub = mix(C_VEGD, C_VEG, vtone);
  cScrub = mix(cScrub, C_VEGT * 0.9, smoothstep(-45.0, -5.0, dd) * 0.55);
  alb = mix(alb, cScrub, scrub);
  refl *= 1.0 - scrub;
  grass = mix(grass, 1.0, scrub);
  float sandM = gStep(0.0, dd + nB.r * 55.0 + nA.b * 20.0, 2.0 + 0.5 * fwD);
  float wetS = smoothstep(-13.0, -3.0, d);
  vec3 cSand = C_SAND * (1.0 + 0.35 * nB.a + 0.25 * nA.g);
  cSand = mix(cSand, C_SANDW, wetS * 0.85);
  alb = mix(alb, cSand, sandM);
  refl = mix(refl, wetS * 0.40, sandM);
  grass *= 1.0 - sandM;

  // -- sea: depth tint, swell, surf lines (all a pure function of uTime) --
  float run = 2.2 * sin(uTime * 0.45 + along * 0.021 + 4.0 * gN1f(along / 90.0 + 31.0, fwAl / 90.0));   // swash
  float sea = gStep(run, d, 0.3 + 0.5 * fwD);
  float seaR = 0.0;
  float swell = 0.0;
  if (d > -30.0) {
    vec3 cSea = mix(C_SEA1, C_SEA0, exp(-max(d, 0.0) / 70.0));
    cSea = mix(cSea, C_SANDW * 0.92, exp(-max(d - run, 0.0) / 7.0) * 0.85);      // the sand shows through the shallows
    float foam = 0.0;
    float kS = 1.0 - smoothstep(4.0, 16.0, fwD);
    if (kS > 0.0) {
      float sn = gVn(vec2(along / 310.0, d / 520.0) + vec2(2.7, 8.8), max(fwAl / 310.0, fwD / 520.0)) - 0.5;
      float s1 = 0.5 + 0.5 * sin(d * 0.172 + uTime * 0.95 + sn * 9.0);
      float s2 = 0.5 + 0.5 * sin((d * 0.93 + along * 0.36) * 0.262 + uTime * 1.25 - sn * 6.0);
      swell = (0.65 * (s1 * s1 - 0.375) + 0.35 * (s2 * s2 - 0.375)) * kS * smoothstep(15.0, 110.0, d) * (0.3 + 2.4 * abs(sn));
    }
    if (d < 95.0) {
      float lace = clamp(0.55 + 2.4 * nB.g + 2.0 * nC.b + 1.2 * nB.a, 0.0, 1.0);
      for (int i = 0; i < 3; i++) {
        float fi = float(i);
        float cyc = uTime / 27.0 + fi * 0.3333 + fi * fi * 0.041 + 0.19;
        float n0 = floor(cyc);
        float ph = cyc - n0;
        float seed = fi * 17.3 + n0 * 7.1;
        float dl = 60.0 * (1.0 - ph)
                 + (gN1f(along / 95.0 + seed, fwAl / 95.0) - 0.5) * 20.0
                 + (gN1f(along / 23.0 + seed * 1.7, fwAl / 23.0) - 0.5) * 4.0;
        float x = d - dl + nB.r * 5.0 + nC.b * 1.5;       // > 0 on the seaward side of the (scalloped) breaking front
        float len = 4.0 + 5.0 * gN1f(along / 41.0 + seed * 2.3, fwAl / 41.0) + 0.5 * fwD;
        float sft = 0.3 + 0.5 * fwD;
        float tail = smoothstep(-sft, sft, x) * exp(-max(x, 0.0) / len) * (len - 0.5 * fwD) / len;
        float front = gBand(x, -0.2, 0.7 + 1.6 * clamp(0.5 + 2.0 * nB.b, 0.0, 1.0), fwD) * (0.55 + 0.45 * lace);
        float env = smoothstep(0.0, 0.14, ph) * (1.0 - smoothstep(0.86, 1.0, ph));
        float brk = smoothstep(0.30, 0.52, gN1f(along / 55.0 + seed * 3.1 + ph * 0.6, fwAl / 55.0));
        foam += (0.9 * front + 0.75 * tail * lace) * env * mix(0.30, 1.0, brk);
      }
      foam += (1.0 - smoothstep(5.0, 55.0, d)) * clamp(1.6 * nB.g + 1.2 * nC.b - 0.12, 0.0, 0.22);      // residual foam
      foam += gBand(d - run, -0.3, 1.4, fwD) * (0.35 + 0.9 * lace) * 0.7;                               // swash edge
    }
    foam = clamp(foam, 0.0, 1.0);
    cSea = mix(cSea, C_FOAM, foam);
    alb = mix(alb, cSea, sea);
    refl *= 1.0 - sea;
    grass *= 1.0 - sea;
    seaR = sea * (1.0 - foam);
  }
  // for an eye below the crest of the dune ridge on its landward side, the ridge hides the beach and the sea behind it
  float camIn = (cameraPosition.x - X0 - SL * cameraPosition.z) * INV;
  float hide = (1.0 - smoothstep(-140.0, -60.0, camIn)) * (1.0 - smoothstep(2.5, 6.0, cameraPosition.y)) * smoothstep(-bw - 60.0, -bw - 20.0, d);
  alb = mix(alb, cVeg, hide);
  refl *= 1.0 - hide;
  seaR *= 1.0 - hide;
  grass = mix(grass, 1.0, hide);

  // -- graded clearings (sand / gravel) with soft ragged edges --
  float clr = 0.0;
  float en = nA.r * 95.0 + nB.r * 26.0;
${clearingCode}
  clr = max(clr, 1.0 - smoothstep(-8.0, 8.0, length(p - vec2(${fl(ROAD_X1 + 6)}, ${fl(C.ROAD.z - 20)})) - 34.0 + 0.4 * en));   // apron at the road end
  if (clr > 0.0) {
    vec4 nE = gTile(p, dpx, dpy, vec2(3.0, 1.0), 220.0);           // tile ~70 m, a second track direction
    vec3 cGr = C_GRAV * (1.0 + 0.25 * nA.g + 0.30 * nB.g);
    cGr = mix(cGr, vec3(0.400, 0.375, 0.335), smoothstep(0.02, 0.20, nA.r) * 0.25);                    // paler compacted ground
    vec2 bq = vec2(0.990 * p.x + 0.139 * p.y, 0.990 * p.y - 0.139 * p.x);                             // graded lots, 8 degrees off the axes
    float kB = gKeep(fp / 40.0);
    float eB = clamp(0.03 + fp / 40.0, 0.03, 0.5);
    cGr *= 1.0 + kB * (0.15 * (gBlocks(bq / vec2(58.0, 44.0) + 3.3, eB) - 0.5) + 0.09 * (gBlocks(bq / vec2(23.0, 31.0) + 9.1, min(2.0 * eB, 0.5)) - 0.5));
    float trk = smoothstep(0.17, 0.33, nB.a) * smoothstep(-0.10, 0.12, nA.g) + smoothstep(0.17, 0.33, nE.a) * smoothstep(-0.10, 0.12, -nA.g);
    cGr *= 1.0 - 0.11 * min(trk, 1.0);                                                                  // tyre tracks, one heading per patch
    alb = mix(alb, cGr, clr);
    refl *= 1.0 - clr;
    grass *= 1.0 - clr;
  }

  // -- access road: asphalt, pale shoulders, mown verge --
  float rz = p.y - ROAD_Z;
  float rEnd = smoothstep(${fl(ROAD_X0 - 100)}, ${fl(ROAD_X0)}, p.x) * (1.0 - smoothstep(${fl(ROAD_X1 - 10)}, ${fl(ROAD_X1 + 4)}, p.x));
  if (rEnd > 0.0 && abs(rz) < 40.0 + fwZ) {
    float ej = nB.r * 5.0 + nC.b * 1.2;                  // ragged outer edges
    float verge = gBand(rz, -ROAD_HW - 8.0 + ej, ROAD_HW + 8.0 + ej, fwZ + 6.0) * rEnd;
    float shld = gBand(rz, -ROAD_HW - 3.0 + 0.4 * ej, ROAD_HW + 3.0 + 0.4 * ej, fwZ) * rEnd;
    float asph = gBand(rz, -ROAD_HW, ROAD_HW, fwZ) * rEnd;
    alb = mix(alb, mix(C_VEGT, C_VEG, 0.45) * (1.0 + 1.2 * nB.g), verge * 0.8 * (1.0 - clr));
    refl *= 1.0 - verge;
    grass = mix(grass, 1.0, verge * (1.0 - clr));
    alb = mix(alb, vec3(0.330, 0.300, 0.255) * (1.0 + 0.6 * nB.g), shld);
    grass *= 1.0 - shld;
    float wheel = gBand(abs(abs(rz) - 1.85), 0.55, 1.15, fwZ);            // tyre-polished wheel paths, two per lane
    alb = mix(alb, C_ASPH * (1.0 + 0.5 * nB.g + 0.10 * wheel), asph);
    float wear = clamp(0.75 + 1.6 * nC.b + 1.0 * nB.b, 0.35, 1.0);
    float lineY = (gBand(rz, 0.07, 0.19, fwZ) + gBand(rz, -0.19, -0.07, fwZ)) * asph * wear;
    float lineW = (gBand(rz, ROAD_HW - 0.95, ROAD_HW - 0.82, fwZ) + gBand(rz, -ROAD_HW + 0.82, -ROAD_HW + 0.95, fwZ)) * asph * wear;
    alb = mix(alb, vec3(0.400, 0.310, 0.060), lineY * 0.75);
    alb = mix(alb, vec3(0.430, 0.430, 0.420), lineW * 0.70);
  }

  // -- close-range detail: tufts and wind-combed blades on vegetation, grain everywhere else --
  // (only the fine-grained channels of each tile are used here, so no tile ever shows its period)
  float dG = 1.2 * nB.b + 0.6 * nB.g + 1.3 * nC.b + 1.6 * nC.a + 1.0 * nD.a + 0.6 * nD.b;
  float dS = 0.2 * nB.b + 0.35 * nC.b + 0.55 * nD.b;
  alb *= exp(grass * dG * 0.7 + (1.0 - grass) * (1.0 - refl) * dS);

  // -- daylight on an upward-facing plane, plus the sky mirrored in the water --
  float lit = sunLit(vWorld);
  vec3 irr = uSkyColor * mix(0.8, 1.0, lit) + uSunColor * max(uSunDir.y, 0.0) * lit;
  vec3 col = alb * irr;
  float c1 = 1.0 - vy;
  float c3 = c1 * c1 * c1;
  float fCalm = 0.02 + 0.60 * c3 * c1;
  float fSea = (0.02 + 0.44 * pow(c1, 3.3)) * (1.0 + 0.7 * swell);
  col = mix(col, mix(uSkyColor, uFogColor, 0.50 * c3), refl * fCalm);
  col = mix(col, mix(uSkyColor, uFogColor, 0.45 * c3), seaR * fSea);
  float glint = pow(max(dot(vec3(-V.x, V.y, -V.z), uSunDir), 0.0), 18.0);
  col += uSunColor * 5.0 * glint * (refl * fCalm + 0.6 * seaR * fSea);
  col *= 0.92 + 0.16 * clamp(0.5 + 0.9 * (wr.x - 0.5) + 0.9 * (ls.x - 0.5), 0.0, 1.0);    // very low-frequency +/-8 % mottle

  col = applyFog(col, dist);
  // pixels whose centre lies beyond the plane's horizon receive extrapolated garbage: paint them as haze
  float vz = (viewMatrix * vec4(wp, 1.0)).z;
  if (vz > 0.0 || isnan(dist) || isinf(dist) || !(dist < 2.5e5)) col = uFogColor;
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

  // ───────────────────────────── terrain mesh ─────────────────────────────
  // A single flat sheet. It is tessellated (finely near the origin, coarsely toward the rim) only so that
  // the interpolated world position stays exact to well under a millimetre around the site.
  function buildTerrainGeometry() {
    const HALF = 60000;
    const N = 48;
    const K = 6.0;
    const n1 = 2 * N + 1;
    const axis = new Float32Array(n1);
    const sk = Math.sinh(K);
    for (let i = 0; i < n1; i++) axis[i] = HALF * Math.sinh(K * (i - N) / N) / sk;
    const pos = new Float32Array(n1 * n1 * 3);
    let o = 0;
    for (let j = 0; j < n1; j++) {
      for (let i = 0; i < n1; i++) { pos[o++] = axis[i]; pos[o++] = 0; pos[o++] = axis[j]; }
    }
    const idx = new Uint16Array((n1 - 1) * (n1 - 1) * 6);
    o = 0;
    for (let j = 0; j < n1 - 1; j++) {
      for (let i = 0; i < n1 - 1; i++) {
        const a = j * n1 + i;      // (x0, z0)
        const b = a + n1;          // (x0, z1)
        const c = a + 1;           // (x1, z0)
        const d = b + 1;           // (x1, z1)
        idx[o++] = a; idx[o++] = b; idx[o++] = c;
        idx[o++] = b; idx[o++] = d; idx[o++] = c;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), HALF * Math.SQRT2);
    return g;
  }

  // ───────────────────────────── blade atlas ─────────────────────────────
  // Four clump silhouettes side by side, rasterised once into a DataTexture.
  //   R = blade brightness, G = dryness (0 green .. 1 tan), B = coverage (the alpha-test channel).
  function buildBladeAtlas() {
    const CELL = low ? 128 : 256;
    const COLS = 4;
    const W = CELL * COLS;
    const H = CELL;
    const cov = new Float32Array(W * H);
    const val = new Float32Array(W * H).fill(0.72);
    const dry = new Float32Array(W * H).fill(0.30);
    const rnd = ctx.rng(90210);
    const S = CELL / 256;

    // One blade (or plume), rasterised row by row between heights h0 and h1 (0..1 of the cell).
    // xBase, lean and widths are in texels of a 256-texel cell; the centre line is x = xBase + lean * t^curve.
    function stroke(col, xBase, lean, curve, h0, h1, width, tipW, bright, dryness, plume) {
      const x0 = col * CELL;
      const ya = Math.max(0, Math.floor(h0 * H));
      const yb = Math.min(H - 2, Math.floor(h1 * H));
      for (let y = ya; y < yb; y++) {
        const t = (y + 0.5) / (h1 * H);
        const xc = x0 + (xBase + lean * Math.pow(t, curve)) * S;
        const slope = (lean * curve * Math.pow(t, curve - 1) * S) / (h1 * H);
        const prof = plume ? Math.sin(Math.PI * Math.min(1, ((y + 0.5 - ya) / Math.max(1, yb - ya)) * 0.94 + 0.03)) : Math.pow(1 - t, 0.75);
        const hw = 0.5 * (tipW + (width - tipW) * prof) * S * Math.sqrt(1 + slope * slope);
        const peak = Math.min(1, 2 * hw);
        const b = plume ? bright : bright * (0.55 + 0.45 * t);
        const dr = plume ? dryness : Math.min(1, dryness + 0.5 * Math.pow(t, 1.5));
        const xa = Math.max(x0 + 1, Math.floor(xc - hw - 1));
        const xb = Math.min(x0 + CELL - 2, Math.ceil(xc + hw + 1));
        for (let x = xa; x <= xb; x++) {
          const c = Math.min(peak, Math.max(0, hw + 0.5 - Math.abs(x + 0.5 - xc)));
          if (c <= 0) continue;
          const k = y * W + x;
          cov[k] = c + cov[k] * (1 - c);
          val[k] += (b - val[k]) * c;
          dry[k] += (dr - dry[k]) * c;
        }
      }
    }

    function clump(col, count, spread, hMin, hMax, fan, wMin, wMax, dryShare) {
      const list = [];
      for (let i = 0; i < count; i++) {
        const g = (rnd() + rnd() + rnd()) / 1.5 - 1;                 // roughly gaussian, -1..1
        const xBase = 128 + g * spread;
        const edge = Math.min(1, Math.abs(g));
        const height = (hMin + (hMax - hMin) * Math.pow(rnd(), 0.6)) * (1 - 0.28 * edge * edge);
        const lean = g * fan + (rnd() - 0.5) * 26;
        const isDry = rnd() < dryShare;
        list.push({
          depth: rnd(), xBase, lean, height,
          curve: 1.3 + 1.2 * rnd(),
          width: wMin + (wMax - wMin) * rnd(),
          dryness: isDry ? 0.62 + 0.38 * rnd() : 0.22 * rnd(),
        });
      }
      list.sort((a, b) => a.depth - b.depth);                         // back blades first, front blades last
      for (const b of list) {
        const lean = Math.max(10 - b.xBase, Math.min(246 - b.xBase, b.lean));
        stroke(col, b.xBase, lean, b.curve, 0, b.height, b.width, 0.8, 0.55 + 0.45 * b.depth, b.dryness, false);
      }
    }

    // thatch: short dense growth that closes the base of every clump
    for (let col = 0; col < COLS; col++) clump(col, col === 3 ? 30 : 70, col === 3 ? 34 : 66, 0.08, 0.30, 16, 5.0, 8.0, 0.45);
    clump(0, 260, 70, 0.45, 0.97, 30, 2.2, 4.2, 0.30);   // dense upright tuft
    clump(1, 300, 84, 0.34, 0.86, 22, 2.2, 4.0, 0.34);   // wide, lower clump
    clump(2, 170, 56, 0.50, 0.98, 42, 2.0, 3.8, 0.40);   // sparser, leaning tuft
    // reed tuft: long leaves, then stems carrying pale seed plumes
    clump(3, 46, 40, 0.38, 0.72, 78, 4.2, 6.6, 0.40);
    for (let i = 0; i < 17; i++) {
      const g = (rnd() + rnd()) - 1;
      const xBase = 128 + g * 30;
      const height = 0.70 + 0.27 * rnd();
      const lean = Math.max(22 - xBase, Math.min(234 - xBase, g * 26 + (rnd() - 0.5) * 30));
      const curve = 1.2 + 0.8 * rnd();
      stroke(3, xBase, lean, curve, 0, height, 5.4, 2.6, 0.80 + 0.2 * rnd(), 0.75, false);
      stroke(3, xBase, lean, curve, height * 0.76, height, 11.0, 2.6, 0.86, 0.82, true);   // plume over the top quarter
    }

    const data = new Uint8Array(W * H * 4);
    for (let k = 0; k < W * H; k++) {
      data[4 * k] = Math.round(255 * Math.min(1, Math.max(0, val[k])));
      data[4 * k + 1] = Math.round(255 * Math.min(1, Math.max(0, dry[k])));
      data[4 * k + 2] = Math.round(255 * Math.min(1, Math.max(0, cov[k])));
      data[4 * k + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.name = 'GroundBladeAtlas';
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = Math.max(1, Math.min(4, maxAniso));
    tex.colorSpace = THREE.NoColorSpace;      // data channels, not a colour map
    tex.needsUpdate = true;
    return tex;
  }

  // ───────────────────────────── grass cards ─────────────────────────────
  const grassVertex = /* glsl */`
attribute vec4 aA;     // x: atlas column, y: random phase, z: green hue mix, w: dryness bias
attribute vec4 aB;      // x: brightness, y: yaw offset (rad), z: mirror (+1 / -1), w: sway gain
uniform float uTime;
varying vec2 vUv;
varying vec4 vTint;
varying vec3 vWorld;
void main() {
  vec3 base = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
  float cw = instanceMatrix[0].x;
  float ch = instanceMatrix[1].y;
  // upright card turned about Y to face the camera (plus a small fixed yaw so the cards are not all parallel)
  vec2 toC = cameraPosition.xz - base.xz;
  float dc = max(length(toC), 0.001);
  toC /= dc;
  float cy = cos(aB.y);
  float sy = sin(aB.y);
  vec2 fwd = vec2(toC.x * cy - toC.y * sy, toC.x * sy + toC.y * cy);
  vec2 side = vec2(fwd.y, -fwd.x) * aB.z;
  float k = position.y;                                   // 0 at the base, 1 at the top
  float elev = max(cameraPosition.y - base.y, 0.0) / dc;  // tangent of the angle the card is looked down on from
  // the cards sink into the terrain far from the camera (sub-pixel) and when seen from steeply above (they are upright)
  float lod = (1.0 - smoothstep(800.0, 1300.0, dc)) * (1.0 - smoothstep(0.35, 0.90, elev));
  vec3 wp = base + vec3(side.x, 0.0, side.y) * (position.x * cw) + vec3(0.0, k * ch * lod, 0.0);
  // wind: slow gust fronts travelling downwind plus a little individual flutter (pure function of uTime)
  vec2 wdir = vec2(${fl(WX)}, ${fl(WZ)});
  float gust = sin(dot(base.xz, wdir) * 0.145 - uTime * 0.80 + 1.7 * sin(dot(base.xz, vec2(-wdir.y, wdir.x)) * 0.031));
  float flut = sin(uTime * 2.3 + aA.y * 6.2832) + 0.5 * sin(uTime * 3.7 + aA.y * 17.0);
  float bend = (0.070 + 0.060 * gust + 0.018 * flut) * aB.w * ch * lod;
  wp.xz += wdir * (bend * k * k);
  wp.y -= 0.35 * bend * bend / max(ch, 0.1) * k;
  vUv = vec2((aA.x + mix(0.012, 0.988, uv.x)) * 0.25, uv.y);
  // w: optical depth of the clump (per unit of 1 - v). From afar or from above only the lit crowns register,
  // so the self-shading eases off.
  vTint = vec4(aA.z, aA.w, aB.x, ch * mix(1.6, 0.6, max(smoothstep(30.0, 220.0, dc), smoothstep(0.06, 0.25, elev))));
  vWorld = wp;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

  const grassFragment = /* glsl */`
uniform sampler2D uBlades;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
varying vec2 vUv;
varying vec4 vTint;        // green hue mix, dryness bias, brightness, optical depth of the clump
varying vec3 vWorld;
${ctx.glsl.shadow}
${ctx.glsl.fog}
void main() {
  vec4 tx = texture2D(uBlades, vUv);
  // alpha test at 0.4, sharpened to about one pixel so alpha-to-coverage can anti-alias the blade edges
  float cov = clamp((tx.b - 0.4) / max(fwidth(tx.b), 0.0001) + 0.5, 0.0, 1.0);
  if (cov < 0.2) discard;
  float dry = clamp(tx.g * 1.15 + (vTint.y - 0.5) * 0.9, 0.0, 1.0);
  vec3 green = mix(vec3(0.084, 0.098, 0.028), vec3(0.142, 0.158, 0.040), vTint.x);
  vec3 alb = mix(green, vec3(0.228, 0.185, 0.075), dry) * (0.55 + 0.62 * tx.r) * vTint.z;
  // sun and skylight die away exponentially with depth below the top of the clump
  float ao = max(exp(-vTint.w * (1.0 - vUv.y)), 0.09);
  vec3 irr = (uSkyColor + uSunColor * max(uSunDir.y, 0.0) * sunLit(vWorld)) * ao + uGroundColor * (1.0 - ao) * 0.25;
  vec3 col = applyFog(alb * irr, length(vWorld - cameraPosition));
  gl_FragColor = vec4(col, cov);
}
`;

  // deterministic lattice noise for patchiness of the planting
  function patchNoise(x, z, seed) {
    const h = (ix, iz) => {
      let n = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 1274126177);
      n = Math.imul(n ^ (n >>> 13), 1103515245);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const ix = Math.floor(x), iz = Math.floor(z);
    let fx = x - ix, fz = z - iz;
    fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
    const a = h(ix, iz), b = h(ix + 1, iz), c = h(ix, iz + 1), d = h(ix + 1, iz + 1);
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  }

  function buildGrass(atlas) {
    const nGrass = low ? 4000 : 9000;
    const nReeds = low ? 36 : 60;
    const cards = [];
    const rnd = ctx.rng(7001);
    const camX = C.PHOTO_CAM.x;
    const camZ = C.PHOTO_CAM.z;
    const span = WEDGE.far - WEDGE.near;
    let guard = 0;
    while (cards.length < nGrass && guard++ < nGrass * 60) {
      const r = WEDGE.near + span * rnd();
      const t = (r - WEDGE.near) / span;
      const hw = WEDGE.halfNear + (WEDGE.halfFar - WEDGE.halfNear) * t;
      // constant number of overlapping layers along any sight line: density ~ 1 / distance
      if (rnd() > (hw / r) / (WEDGE.halfNear / WEDGE.near)) continue;
      let u = rnd() * 2 - 1;
      if (rnd() < 0.08) u *= 1 + 0.3 * rnd();                           // a few strays outside the wedge
      const x = camX + u * hw;
      const z = camZ - r;
      // an irregular outline instead of a ruled wedge: the borders wander, and the planting thins out and
      // gets shorter toward them so the patch melts into the terrain from any viewpoint
      const wander = patchNoise(x / 47 + 3, z / 47, 5) - 0.5;
      const border = Math.min((r - WEDGE.near) / 10 + 0.5, (WEDGE.far - r) / 70 + 0.6 * wander, (1 - Math.abs(u)) / 0.24 + 1.2 * wander);
      if (border < 0.25 && rnd() > 0.35 + 2.6 * Math.max(border, 0)) continue;
      const edge = Math.min(1, Math.max(0, border));
      const pH = patchNoise(x / 14, z / 14, 11);
      const pT = patchNoise(x / 19 + 40, z / 19, 23);
      const pG = patchNoise(x / 33, z / 33 + 70, 37);
      let h = (1.6 - 0.6 * t) * (0.60 + 0.40 * rnd()) * (0.78 + 0.44 * pH);
      h = Math.min(1.6, Math.max(0.7, h)) * (0.5 + 0.5 * edge * edge * (3 - 2 * edge));
      // (with fewer cards on the low tier they are made wider so the canopy still closes)
      const w = Math.min(2.2, (low ? 1.15 : 0.8) + (low ? 1.05 : 1.4) * Math.pow(rnd(), low ? 1.0 : 1.3) + 0.25 * (h - 1));
      const v = rnd();
      cards.push({
        x, z, r, w: Math.max(0.8, w), h,
        col: v < 0.40 ? 0 : v < 0.75 ? 1 : 2,
        phase: rnd(),
        hue: Math.min(1, Math.max(0, 0.75 * pG + 0.5 * rnd() - 0.2)),
        dry: Math.min(1, Math.max(0, 0.22 + 0.55 * (pT - 0.5) + 0.60 * t + 0.30 * (rnd() - 0.5))),
        bright: (0.58 + 0.28 * rnd()) * (0.80 + 0.80 * (1 - Math.exp(-t / 0.18))),
        yaw: (rnd() - 0.5) * 0.7,
        mirror: rnd() < 0.5 ? -1 : 1,
        sway: 0.7 + 0.6 * rnd(),
      });
    }
    // Taller reed tufts break the top edge. They are the only cards that rise above the photographer's horizon,
    // so the sight line to the launch site (both towers and what stands between them) is kept clear of them.
    const az0 = Math.atan2(Math.min(C.TOWER_A.x, C.TOWER_B.x) - 60 - camX, camZ - C.TOWER_A.z);
    const az1 = Math.atan2(Math.max(C.TOWER_A.x, C.TOWER_B.x) + 80 - camX, camZ - C.TOWER_B.z);
    let reeds = 0;
    guard = 0;
    while (reeds < nReeds && guard++ < nReeds * 40) {
      const r = 28 + 270 * Math.pow(rnd(), 1.6);
      const t = (r - WEDGE.near) / span;
      const hw = (WEDGE.halfNear + (WEDGE.halfFar - WEDGE.halfNear) * t) * 0.9;
      const x = camX + (rnd() * 2 - 1) * hw;
      const az = Math.atan2(x - camX, r);
      if (az > az0 && az < az1) continue;
      cards.push({
        x, z: camZ - r, r,
        w: 1.0 + 0.8 * rnd(), h: 1.7 + 0.5 * rnd(),
        col: 3, phase: rnd(), hue: 0.3 + 0.4 * rnd(), dry: 0.55 + 0.3 * rnd(),
        bright: 0.90 + 0.25 * rnd(), yaw: (rnd() - 0.5) * 0.5, mirror: rnd() < 0.5 ? -1 : 1, sway: 1.0 + 0.5 * rnd(),
      });
      reeds++;
    }
    cards.sort((a, b) => a.r - b.r);       // nearest first: later (farther) cards fail the depth test early

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1));
    const n = cards.length;
    const aA = new Float32Array(n * 4);
    const aB = new Float32Array(n * 4);

    const material = new THREE.ShaderMaterial({
      name: 'GroundGrass',
      uniforms: { ...ctx.shared, uBlades: { value: atlas } },
      vertexShader: grassVertex,
      fragmentShader: grassFragment,
      side: THREE.DoubleSide,
      alphaToCoverage: true,          // the scene target is multisampled; without MSAA this is a plain alpha test
    });
    const mesh = new THREE.InstancedMesh(geo, material, n);
    const m = mesh.instanceMatrix.array;
    for (let i = 0; i < n; i++) {
      const c = cards[i];
      const o = i * 16;
      m.fill(0, o, o + 16);
      m[o] = c.w; m[o + 5] = c.h; m[o + 10] = 1; m[o + 15] = 1;
      m[o + 12] = c.x; m[o + 13] = 0; m[o + 14] = c.z;
      aA[i * 4] = c.col; aA[i * 4 + 1] = c.phase; aA[i * 4 + 2] = c.hue; aA[i * 4 + 3] = c.dry;
      aB[i * 4] = c.bright; aB[i * 4 + 1] = c.yaw; aB[i * 4 + 2] = c.mirror; aB[i * 4 + 3] = c.sway;
    }
    geo.setAttribute('aA', new THREE.InstancedBufferAttribute(aA, 4));
    geo.setAttribute('aB', new THREE.InstancedBufferAttribute(aB, 4));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.name = 'grass';
    mesh.frustumCulled = false;
    return mesh;
  }

  // ───────────────────────────── assembly ─────────────────────────────
  // The grass material is created before the terrain material on purpose: three.js draws opaque objects in
  // material order, so the cards go down first and the (much costlier) terrain shader is skipped behind them.
  if (!cache.groundBladeAtlas) cache.groundBladeAtlas = buildBladeAtlas();
  const grass = buildGrass(cache.groundBladeAtlas);

  if (!cache.groundNoiseTile) cache.groundNoiseTile = buildNoiseTile();
  const terrainMaterial = new THREE.ShaderMaterial({
    name: 'GroundTerrain',
    uniforms: { ...ctx.shared, uNoiseTile: { value: cache.groundNoiseTile } },
    vertexShader: terrainVertex,
    fragmentShader: terrainFragment,
    polygonOffset: true,            // lets coplanar slabs and decals of other modules win the depth test
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 2,
  });
  const terrain = new THREE.Mesh(buildTerrainGeometry(), terrainMaterial);
  terrain.name = 'terrain';
  terrain.frustumCulled = false;

  const group = new THREE.Group();
  group.name = 'ground';
  group.add(terrain);
  group.add(grass);

  return {
    group,
    // Everything animated here (surf, swell, grass sway) reads ctx.uTime in the shaders, so there is nothing to do per frame.
    update(state) {},
  };
}
