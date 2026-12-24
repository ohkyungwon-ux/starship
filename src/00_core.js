// ─────────────────────────────────────────────────────────────────────────────
// 00_core.js — constants, shared context and GLSL chunks.
//
// Every file in src/ whose name starts with two digits is concatenated, in
// filename order, into ONE inline <script type="module"> (see tools/build.js).
// They all share one module scope, and `THREE` is a binding in that scope.
//
// This page is a scripted, keyframed cinematic. Nothing here simulates flight:
// the vehicle's motion comes from hand-authored animation curves (05_choreo.js)
// traced from a reference photograph.
// ─────────────────────────────────────────────────────────────────────────────

const DEG = Math.PI / 180;

// World: metres, +Y up, ground at y = 0. The catch tower ("tower A") stands at
// the origin and its arms reach toward +X. The vehicle's path lies in the plane
// z = 0 and arrives from -X. The reference photograph was taken from +Z,
// looking toward -Z (so +X is to the right in the photo).
const C = {
  EXPOSURE: 0.36,                    // post exposure; scene radiance 1.0 = a typical patch of overcast sky

  SHIP: {
    length: 52.1,                    // published length; local y from -26.05 (engine end) to +26.05 (nose tip)
    radius: 4.5,
    catchPinY: 11.95,                // local y of the underside of the two lift pins: 38 m above the base
    engineY: -27.25,                 // local y of the centre-engine nozzle exits (1.2 m below the base)
    flapSpan: 4.0,                   // outboard reach of a rear flap: 9 m body + 2 x 4 m = the published 17 m span
    flapAftTopY: -12.55,             // local y of the top edge of the rear flaps
    plumeMax: 58,                    // flame length (m) at full visual throttle
  },

  TOWER_A: { x: 0, z: 0, height: 146, width: 12 },
  TOWER_B: { x: 192, z: -285, height: 146, width: 12, armTopY: 42 },
  CATCH: { x: 26.6, y: 118.6, z: 0 },   // ship body-centre position once it hangs on the arms
  ARM_TOP_Y: 130.55,                    // = CATCH.y + SHIP.catchPinY : top surface of the arm landing rails
  ARM: { length: 38, closedInnerZ: 5.0, openDeg: 24 },
  MOUNT: { x: 26.6, z: 0, topY: 22, radius: 11 },   // launch mount under the catch point

  // Photographer's camera, fitted to the reference photo (portrait, 2:3).
  PHOTO_CAM: { x: -78.4, y: 2.0, z: 1900, pitchDeg: 16.04, vfovDeg: 36.7, aspect: 833 / 1250 },

  COAST: { x0: 560, slope: 0.16 },      // shoreline x = x0 + slope * z (+ noise); the sea is on the +X side
  ROAD: { z: 150, halfWidth: 4.5 },     // access road running along -X toward the site
  CLEARINGS: [                          // graded sand/gravel around the two pads (ellipses on the ground)
    { x: 55, z: -15, rx: 190, rz: 140 },
    { x: 205, z: -285, rx: 170, rz: 130 },
  ],
  WIND: { x: -5.0, z: -2.5 },           // m/s drift for smoke, steam and low cloud
  CLOUD_BASE: 2100,                     // m

  // Timeline (seconds). All of it is animation timing, authored by hand.
  T: {
    G1: 5.0,              // first photographic exposure
    GHOST_DT: 1.25,       // spacing of the first six exposures
    IGNITE: 9.85,         // first centre engine lights
    ENGINE_STAGGER: 0.4,  // delay between the three engine starts (read off the broadcast engine indicator)
    STARTUP_DUR: 1.3,     // length of each start-up flare
    FLIP: 11.25,          // rotation from horizontal to tail-down begins
    CATCH: 27.25,         // lift pins touch the arms
    SINGLE_OFF: 10.8,     // seconds after IGNITE at which the lone centre engine shuts down
    CUTOFF: 28.25,        // last engine off
    END: 40.0,
  },

  // Chapter 1: the booster catch. It has a timeline of its own, so C.T above (which the CFD cases were cut from)
  // stays as it is. Length and diameter are the published ones; the rest is chosen for the picture.
  BOOSTER: {
    length: 72.3,                    // local y from -36.15 (engine end) to +36.15 (top of the hot-stage ring)
    radius: 4.5,
    catchPinY: 25.5,                 // local y of the underside of the two catch points, under the side fins
    // Grid fins, estimated: the older fins are reported as about 5 x 2.5 m and these as 50 % larger, read here as
    // area (as most reports put it). Read as length it would be 7.5 x 3.75 m.
    finSpan: 6.1, finWidth: 3.1,     // outboard, and across
    engineY: -37.25,                 // local y of the nozzle exits
    plumeMax: 74,                    // flame length (m) at full visual throttle
    T: {
      IGNITE: 5.0,          // first of the 13 engines lights
      ENGINE_STAGGER: 0.14, // delay between the groups of engines
      STARTUP_DUR: 1.0,
      FLIP: 5.8,            // (sound only) the rush of air has given way to the engines
      DOWN: 11.6,           // 13 engines -> the 3 in the centre
      CATCH: 23.0,          // catch points touch the arms
      CUTOFF: 23.9,
      END: 30.0,
    },
  },
};

// Deterministic PRNG (mulberry32). ctx.rng(seed) returns a function () => [0,1).
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// GLSL: value-noise helpers. Do not redefine these names in a shader that
// includes the chunk. Feed them coordinates of modest magnitude (scale world
// metres down so |p| stays below a few thousand) or precision banding appears.
const GLSL_NOISE = /* glsl */`
float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3){ p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float vnoise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash13(i), hash13(i + vec3(1.0, 0.0, 0.0)), u.x),
                mix(hash13(i + vec3(0.0, 1.0, 0.0)), hash13(i + vec3(1.0, 1.0, 0.0)), u.x), u.y);
  float b = mix(mix(hash13(i + vec3(0.0, 0.0, 1.0)), hash13(i + vec3(1.0, 0.0, 1.0)), u.x),
                mix(hash13(i + vec3(0.0, 1.0, 1.0)), hash13(i + vec3(1.0, 1.0, 1.0)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm(vec2 p){
  float a = 0.5; float s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
float fbm3(vec3 p){
  float a = 0.5; float s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vnoise3(p); p = p * 2.02 + vec3(17.1, 3.7, 9.2); a *= 0.5; }
  return s;
}
`;

// GLSL: the same exponential-squared fog three.js applies to built-in
// materials (FogExp2), for custom ShaderMaterials. Needs uFogColor/uFogDensity
// from ctx.shared.
const GLSL_FOG = /* glsl */`
uniform vec3 uFogColor;
uniform float uFogDensity;
float fogFactor(float dist){ float f = uFogDensity * dist; return 1.0 - exp(-f * f); }
vec3 applyFog(vec3 col, float dist){ return mix(col, uFogColor, fogFactor(dist)); }
`;

function createContext(THREE, renderer, scene) {
  // Scene-referred linear colours. Radiance 1.0 = typical overcast sky.
  const fogColor = new THREE.Color().setRGB(1.22, 1.28, 1.35);
  const fogDensity = 1.45e-4;
  const sunDir = new THREE.Vector3(-0.38, 0.80, 0.46).normalize();   // unit vector pointing TO the (veiled) sun
  const light = {
    sunDir,
    // For custom shaders:  radiance = albedo * (ambient + sunColor * max(dot(N, sunDir), 0.0))
    // where ambient = mix(groundColor, skyColor, 0.5 * N.y + 0.5).
    sunColor: new THREE.Color().setRGB(0.46, 0.44, 0.41),
    skyColor: new THREE.Color().setRGB(0.94, 1.0, 1.07),
    groundColor: new THREE.Color().setRGB(0.10, 0.11, 0.085),
  };
  const uTime = { value: 0 };
  const shared = {
    uTime,
    uFogColor: { value: fogColor },
    uFogDensity: { value: fogDensity },
    uSunDir: { value: sunDir },
    uSunColor: { value: light.sunColor },
    uSkyColor: { value: light.skyColor },
    uGroundColor: { value: light.groundColor },
  };

  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  const smallScreen = typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 820;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && smallScreen);

  return {
    THREE, renderer, scene, C,
    uTime, shared, light,
    fog: { color: fogColor, density: fogDensity },
    glsl: { noise: GLSL_NOISE, fog: GLSL_FOG },
    rng: makeRng,
    quality: { tier: mobile ? 'low' : 'high', mobile },
    cache: {},
    choreo: null,      // set by main before createFX is called
  };
}

// Small numeric helpers used by the host files.
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth01 = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const smoothstep = (a, b, x) => smooth01((x - a) / (b - a));
const invLerp = (a, b, x) => (x - a) / (b - a);
