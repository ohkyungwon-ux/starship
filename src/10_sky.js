// ─────────────────────────────────────────────────────────────────────────────
// 10_sky.js — the overcast sky dome (which is also the scene's light source).
//
//   createSky(ctx)  ->  { mesh, update(state) }
//
// mesh    inside-out sphere, radius 1000, drawn first (renderOrder -1000) with
//         depth test/write off. The shader uses nothing but the per-pixel view
//         ray (world position - cameraPosition), cameraPosition and uTime, so
//         the host can render it alone into a cube map from the origin
//         (PMREMGenerator.fromScene) to build the environment light. The
//         vertex shader pins the dome to the far plane, so it is never clipped
//         by whatever `far` that capture (or any camera) uses. Screen-space
//         derivatives of the ray are used for one thing only: to band-limit
//         the noise to what a pixel can resolve, as mip-mapping would.
// update  mesh.position.copy(state.camera.position)
//
// Look: a complete overcast in two layers. A stratocumulus deck at C.CLOUD_BASE
// (dark blue-grey cells, lighter grey lanes) under a smoother sheet 1.2 km
// higher that shows through the gaps: mid grey where it is thick, bright where
// the veiled sun pushes through. The deck opens up in a band about 5 to 30
// degrees above the horizon, a little more toward the sun's azimuth, and
// everything dissolves into uFogColor at the horizon. Below the horizon the
// dome returns a ground-bounce colour (uFogColor -> uGroundColor by -12 deg).
//
// Radiance is linear and scene-referred (1.0 = a typical patch of overcast).
// Measured by interpreting this GLSL on the CPU in float32, from the origin at
// t = 0 (what the environment capture sees): mean over the upper hemisphere
// 1.07 / 1.11 / 1.15 (RGB), cosine-weighted mean 0.88 / 0.91 / 0.95, brightest
// break about 3.1, darkest base about 0.44. The two means stay within 0.5 %
// over the timeline and the 'low' tier is within 1 % of 'high'.
//
// The weather is art-directed, not random: SKY_ORIGIN below was chosen by
// searching weather-map offsets for the one whose view from C.PHOTO_CAM best
// matches the reference photograph (dark mass upper left where the vehicle
// arrives, bright band lower left, darker tongue through the middle) while
// keeping the hemisphere averages above; the match is pinned to the closing
// frame (C.T.END). Changing any noise-domain constant (scales, offsets, warp,
// SKY_AXIS, SKY_ORIGIN) reshuffles the clouds.
// ─────────────────────────────────────────────────────────────────────────────

function createSky(ctx) {
  const THREE = ctx.THREE;
  const C = ctx.C || {};
  const low = !!(ctx.quality && ctx.quality.tier === 'low');

  // Octaves per noise stack. Four stacks per pixel in total: one two-channel
  // warp, the large masses, the cells, and the upper sheet.
  const OCT = low
    ? { warp: 2, mass: 3, cell: 4, sheet: 3 }
    : { warp: 3, mass: 4, cell: 5, sheet: 4 };

  // Layer heights (km above the ground).
  const baseKm = (typeof C.CLOUD_BASE === 'number' ? C.CLOUD_BASE : 2100) / 1000;
  const sheetKm = baseKm + 1.2;

  // Drift (km/s): the deck moves at 14 m/s along the wind, the upper sheet at
  // 8 m/s along a direction turned 18 degrees from it.
  const wind = C.WIND || { x: -5.0, z: -2.5 };
  const windLen = Math.hypot(wind.x, wind.z);
  const wx = windLen > 1e-6 ? wind.x / windLen : 0;
  const wz = windLen > 1e-6 ? wind.z / windLen : 0;
  const veer = 18 * Math.PI / 180;
  const ux = wx * Math.cos(veer) - wz * Math.sin(veer);
  const uz = wx * Math.sin(veer) + wz * Math.cos(veer);
  const DECK_SPEED = 14.0e-3;
  const SHEET_SPEED = 8.0e-3;

  // Where the site sits on the (fixed) weather map, km: xy for the deck, zw for
  // the upper sheet, at timeline time T_REF. The layout was matched to the
  // photograph for the closing shot, so that is the moment it is pinned to;
  // the drift is unwound from there, which also keeps the matched frame
  // independent of the wind speed. See the header before touching these.
  const SKY_ORIGIN = [126.188, 94.594, 102.085, 122.584];
  const T_REF = C.T && typeof C.T.END === 'number' ? C.T.END : 40.0;

  // fbm of the chunk's value noise that (a) returns a z-score (zero mean, about
  // unit variance) and (b) fades each octave to its mean once the pixel
  // footprint `fw` (in units of that octave's lattice, safety factor included)
  // gets too large to resolve it. That is what keeps the distant deck from
  // shimmering, on screen and in the environment capture alike.
  const glslFbm = (name, octaves) => /* glsl */`
float ${name}(vec2 p, float fw) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < ${octaves}; i++) {
    s += a * (vnoise(p) - 0.5) * (1.0 - smoothstep(0.18, 0.55, fw));
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(13.7, 7.1);
    a *= 0.5;
    fw *= 2.0;
  }
  return s * 8.05;
}`;

  const vertexShader = /* glsl */`
varying vec3 vSkyRay;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // Camera-relative: normalised per fragment this is the exact view ray,
  // whatever the sphere's size or position (as long as the camera is inside).
  vSkyRay = wp.xyz - cameraPosition;
  vec4 clip = projectionMatrix * (viewMatrix * wp);
  gl_Position = clip.xyww;   // on the far plane: never clipped by camera.far
}
`;

  const fragmentShader = /* glsl */`
uniform float uTime;
uniform vec3 uFogColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec2 uSkyShell;    // x: deck base, y: upper sheet base (km)
uniform vec4 uSkyOrigin;   // weather-map position of the site (km): xy deck, zw sheet
uniform vec4 uSkyDrift;    // drift (km/s): xy deck, zw sheet

varying vec3 vSkyRay;

${ctx.glsl.noise}

const float SKY_RE = 6371.0;                              // earth radius, km
const vec2 SKY_AXIS = vec2(-0.894427, -0.447214);         // long axis of the cells (the prevailing wind)
const vec3 SKY_LUMA = vec3(0.2126, 0.7152, 0.0722);

// Soft step from 1 (x << 0) to 0 (x >> 0) with long tails: nothing ever
// saturates into a flat plateau.
float skySig(float x) { return 0.5 - 0.5 * x * inversesqrt(1.0 + x * x); }

// Two decorrelated value-noise channels for the price of one.
vec2 skyVn2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash22(i), hash22(i + vec2(1.0, 0.0)), u.x),
             mix(hash22(i + vec2(0.0, 1.0)), hash22(i + vec2(1.0, 1.0)), u.x), u.y);
}

// Domain-warp vector, roughly +-0.4 per channel. Octaves fade with the pixel
// footprint fw exactly as in the fbm below.
vec2 skyWarp(vec2 p, float fw) {
  float a = 0.5;
  vec2 s = vec2(0.0);
  for (int i = 0; i < ${OCT.warp}; i++) {
    s += a * (skyVn2(p) - 0.5) * (1.0 - smoothstep(0.18, 0.55, fw));
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(5.3, 9.1);
    a *= 0.5;
    fw *= 2.0;
  }
  return s;
}
${glslFbm('skyFbmMass', OCT.mass)}
${glslFbm('skyFbmCell', OCT.cell)}
${glslFbm('skyFbmSheet', OCT.sheet)}

void main() {
  vec3 dir = normalize(vSkyRay);
  float sy = dir.y;

  // Where the view ray meets the two cloud shells. The shells follow the
  // earth's curvature, so the hit distance stays finite at the horizon (about
  // 160 km) instead of running off to infinity as it would on a flat plane;
  // above ~10 degrees this equals (H - cam.y) / dir.y to within a percent.
  // Stable form of the ray/sphere root: no cancellation for dir.y >= 0.
  float camKm = cameraPosition.y * 0.001;
  float dh1 = max(uSkyShell.x - camKm, 0.25);
  float dh2 = dh1 + (uSkyShell.y - uSkyShell.x);
  float bq = SKY_RE * max(sy, 0.0);
  float c1 = dh1 * (2.0 * SKY_RE + dh1);
  float c2 = dh2 * (2.0 * SKY_RE + dh2);
  float t1 = c1 / (bq + sqrt(bq * bq + c1));   // km along the ray to the deck
  float t2 = c2 / (bq + sqrt(bq * bq + c2));   // km along the ray to the sheet
  vec2 rel1 = dir.xz * t1;
  vec2 rel2 = dir.xz * t2;

  // Pixel footprint on each shell (km). Taken here, outside the branch below:
  // GLSL gives no guarantee for derivatives inside non-uniform control flow.
  float fw1 = max(length(dFdx(rel1)), length(dFdy(rel1)));
  float fw2 = max(length(dFdx(rel2)), length(dFdy(rel2)));

  vec3 col;
  if (sy > 0.0) {
    // Positions on the weather map (km). Including the camera position gives
    // moving cameras parallax, and the two shells parallax against each other.
    vec2 camXZ = cameraPosition.xz * 0.001;
    vec2 pw = camXZ + uSkyOrigin.xy + rel1 - uSkyDrift.xy * uTime;
    vec2 pu = camXZ + uSkyOrigin.zw + rel2 - uSkyDrift.zw * uTime;

    // Four noise stacks: warp (5.9 km lattice), large masses (2.5 x 3.25 km,
    // stretched along the wind), cells (0.9 x 1.2 km) and the upper sheet
    // (3.8 km). The second argument is the pixel footprint in lattice units
    // times a safety factor: an octave is gone once its lattice cell is
    // smaller than about 3 pixels high in the sky, and already below 5.5
    // pixels near the horizon, where perspective squeezes the cells into thin
    // streaks that would otherwise crawl.
    float aa = mix(3.0, 1.6, smoothstep(0.10, 0.35, sy));
    vec2 w = skyWarp(pw * 0.17 + vec2(3.7, 9.2), fw1 * (0.17 * aa));
    vec2 q = vec2(dot(pw, SKY_AXIS) * (1.0 / 3.25), dot(pw, vec2(-SKY_AXIS.y, SKY_AXIS.x)) * 0.4) + 1.6 * w;
    float zA = skyFbmMass(q + vec2(17.3, 41.7), fw1 * (0.4 * aa));
    float zB = skyFbmCell(mat2(2.224, 1.668, -1.668, 2.224) * q + 1.1 * w.yx + vec2(-23.1, 5.4), fw1 * (1.112 * aa));
    vec2 r = mat2(0.24882, -0.08568, 0.08568, 0.24882) * pu + 0.6 * w.yx;
    float zC = skyFbmSheet(r + vec2(71.9, -13.6), fw2 * (0.2632 * aa));

    // Art direction: where the overcast thins out.
    vec2 sunAz = uSunDir.xz / max(length(uSunDir.xz), 1.0e-4);
    float sunSide = 0.5 + 0.5 * dot(dir.xz, sunAz);          // 1 toward the sun's azimuth, 0 opposite, 0.5 overhead
    float band = smoothstep(0.02, 0.13, sy) * (1.0 - smoothstep(0.27, 0.50, sy));   // about 5..30 degrees up
    float mu = max(dot(dir, uSunDir), 0.0);
    float mu2 = mu * mu;
    float glow = mu2 * mu2 * mu;                              // broad lobe around the veiled sun; no disc
    float thin = band * mix(0.8, 1.0, sunSide);

    // Thickness of the two layers in standard deviations.
    float hL = 0.8 * zA + 0.6 * zB + 0.85 - 1.4 * thin;
    float hU = 0.95 * zC + 0.25 * zA + 0.80 - 1.5 * thin - 0.5 * glow;

    float aL = skySig(-2.0 * (hL + 0.1));   // opacity of the deck: 0 in a gap, 1 in a cell
    float tL = skySig(0.8 * (hL - 1.0));    // deck: 1 at a thin cell edge, 0 in a thick core
    float tU = skySig(1.3 * (hU + 0.5));    // sheet: 1 where it is thin and bright, 0 where thick

    vec3 sunTint = uSunColor / max(dot(uSunColor, SKY_LUMA), 1.0e-4);
    vec3 skyMid = mix(vec3(dot(uSkyColor, SKY_LUMA)), uSkyColor, 0.6);   // mid greys: nearly neutral
    float lThin = mix(3.3, 3.6, sunSide) * mix(0.75, 1.0, band) * (1.0 + 0.35 * glow);

    // Upper sheet: mid grey (thick) to bright near-white (thin).
    vec3 cU = mix(skyMid * 1.04, mix(uSkyColor, sunTint, 0.5) * lThin, tU);
    // Deck: blue-grey core to lighter edge; edges pick up a little of the light above them.
    vec3 cL = mix(uSkyColor * vec3(0.330, 0.340, 0.354), skyMid * (0.91 + 0.21 * tU), tL);
    vec3 cloud = mix(cU, cL, aL);
    // Restrained silver lining on cell edges near the sun.
    cloud += sunTint * (1.8 * glow * aL * (1.0 - aL));

    // Aerial perspective, then the horizon: exactly uFogColor at elevation 0.
    float vis = smoothstep(0.0, 0.156, sy) * exp(-t1 * (1.0 / 30.0));
    col = mix(uFogColor, cloud, vis);
  } else {
    // Ground bounce: uFogColor at the horizon, uGroundColor from -12 degrees down.
    col = mix(uFogColor, uGroundColor, smoothstep(0.0, 0.2079, -sy));
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

  const drift = new THREE.Vector4(wx * DECK_SPEED, wz * DECK_SPEED, ux * SHEET_SPEED, uz * SHEET_SPEED);
  const origin = new THREE.Vector4(
    SKY_ORIGIN[0] + drift.x * T_REF, SKY_ORIGIN[1] + drift.y * T_REF,
    SKY_ORIGIN[2] + drift.z * T_REF, SKY_ORIGIN[3] + drift.w * T_REF);

  const material = new THREE.ShaderMaterial({
    name: 'SkyDome',
    uniforms: {
      ...ctx.shared,
      uSkyShell: { value: new THREE.Vector2(baseKm, sheetKm) },
      uSkyOrigin: { value: origin },
      uSkyDrift: { value: drift },
    },
    vertexShader,
    fragmentShader,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), material);
  mesh.name = 'SkyDome';
  mesh.renderOrder = -1000;
  mesh.frustumCulled = false;

  function update(state) {
    if (state && state.camera) mesh.position.copy(state.camera.position);
  }

  return { mesh, update };
}
