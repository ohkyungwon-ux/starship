// ─────────────────────────────────────────────────────────────────────────────
// 10_sky.js — the clear sky of Flight 16 (which is also the scene's fill light).
//
//   createSky(ctx)  ->  { mesh, update(state), setDisc(on) }
//
// mesh    inside-out sphere, radius 1000, drawn first (renderOrder -1000) with
//         depth test/write off. The shader uses nothing but the per-pixel view
//         ray (world position - cameraPosition), cameraPosition, uTime and the
//         shared light uniforms, so the host can render it alone into a cube
//         map from the origin (PMREMGenerator.fromScene) to build the
//         environment light. The vertex shader pins the dome to the far plane.
// update  mesh.position.copy(state.camera.position)
// setDisc switches the sun's disc off for that capture: the directional light
//         carries the sun, and counting it twice would wash the steel out.
//
// Look: 21 December 2026, mid-afternoon at Starbase. Deep blue overhead, paling
// to a whitish haze at the horizon; all but cloudless at launch, a few small
// cumulus far out over the horizon at the two catches (uClouds). The three key
// colours were read off the launch and catch footage (horizon C5D6E2, 15 degrees
// up 7BAAD0, overhead 2E6AA8) and taken back through the film's tone curve, so
// they are scene radiance here. The brightness around the sun and the darker
// belt a quarter turn away from it follow the usual shapes (a forward haze lobe
// and the Rayleigh phase function), scaled by eye. Where the sun stands is
// worked out from place and time: C.SUN in 00_core.js.
// ─────────────────────────────────────────────────────────────────────────────

function createSky(ctx) {
  const THREE = ctx.THREE;
  const low = !!(ctx.quality && ctx.quality.tier === 'low');
  const OCT = low ? 4 : 5;

  const vertexShader = /* glsl */`
varying vec3 vSkyRay;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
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
uniform vec3 uGroundColor;
uniform float uClouds;     // 0 none, 1 the scattered cumulus of the catches
uniform float uDisc;
varying vec3 vSkyRay;
${ctx.glsl.noise}

const float SKY_RE = 6371.0;                              // earth radius, km
const float BASE = 1.1;                                   // cumulus base, km
const vec3 K15 = vec3(0.39, 0.75, 1.45), ZEN = vec3(0.10, 0.30, 0.74);

// fbm whose octaves fade to their mean once a pixel (fw, in lattice units) can no longer resolve them
float skyFbm(vec2 p, float fw) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < ${OCT}; i++) {
    s += a * (vnoise(p) - 0.5) * (1.0 - smoothstep(0.18, 0.55, fw));
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(13.7, 7.1);
    a *= 0.5; fw *= 2.0;
  }
  return s;
}

void main() {
  vec3 dir = normalize(vSkyRay);
  float sy = dir.y, up = max(sy, 0.0);
  float mu = dot(dir, uSunDir);

  // where the ray meets the cumulus layer, on a round earth (km); its pixel footprint is taken outside any branch
  float dh = max(BASE - cameraPosition.y * 0.001, 0.2);
  float bq = SKY_RE * up, c1 = dh * (2.0 * SKY_RE + dh);
  float far = c1 / (bq + sqrt(bq * bq + c1));
  vec2 rel = dir.xz * far;
  float fw = max(length(dFdx(rel)), length(dFdy(rel)));

  vec3 col;
  if (sy > 0.0) {
    float e = asin(min(up, 1.0));
    col = mix(uFogColor, K15, 1.0 - exp(-e * 6.5));                         // haze thins out over the first 20 degrees
    col = mix(col, ZEN, pow(smoothstep(0.10, 1.35, e), 0.72));
    col *= 0.80 + 0.30 * mu * mu;                                           // darkest a quarter turn from the sun
    float m = max(mu, 0.0), haze = exp(-3.0 * e) + 0.35;
    col += uSunColor * (0.16 * pow(m, 6.0) + 0.30 * pow(m, 40.0) + 0.9 * pow(m, 500.0)) * haze;

    vec2 p = (cameraPosition.xz * 0.001 + rel) - vec2(-5.0, -2.5) * 0.001 * uTime;
    float wide = skyFbm(p * 0.085 + vec2(4.1, 17.6), fw * 0.085 * 2.0);
    float puff = skyFbm(p * 0.62 + vec2(31.7, 8.3), fw * 0.62 * 2.0);
    float dens = smoothstep(0.17, 0.34, 0.75 * puff + 0.65 * wide) * smoothstep(0.015, 0.05, sy) * (1.0 - smoothstep(0.20, 0.34, sy)) * uClouds;
    vec3 lit = uSunColor * (0.62 + 0.25 * pow(m, 3.0)) + vec3(0.42, 0.50, 0.62);
    col = mix(col, mix(lit, col, 0.25 + 0.5 * (1.0 - smoothstep(0.02, 0.16, sy))), 0.85 * dens);
    // a breath of high cirrus, long and thin
    float ci = skyFbm(vec2(p.x * 0.05 + p.y * 0.03, p.y * 0.20 - p.x * 0.11) + 9.0, fw * 0.3);
    col += vec3(0.16, 0.17, 0.17) * smoothstep(0.05, 0.38, ci) * smoothstep(0.03, 0.10, sy) * (1.0 - smoothstep(0.25, 0.6, sy)) * (0.35 + 0.65 * uClouds);
    col += uSunColor * 90.0 * uDisc * smoothstep(0.999983, 0.999992, mu);
  } else {
    col = mix(uFogColor, uGroundColor, smoothstep(0.0, 0.2079, -sy));       // sunlit ground from -12 degrees down
  }
  // for the light capture: shade is filled by haze, walls and ground as well as by blue sky, so it is less blue than the sky is
  if (uDisc < 0.5) col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 0.45);
  gl_FragColor = vec4(col, 1.0);
}
`;

  const own = { uClouds: { value: 1 }, uDisc: { value: 1 } };
  const material = new THREE.ShaderMaterial({
    name: 'SkyDome', uniforms: { ...ctx.shared, ...own }, vertexShader, fragmentShader,
    side: THREE.BackSide, depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), material);
  mesh.name = 'SkyDome'; mesh.renderOrder = -1000; mesh.frustumCulled = false;
  return {
    mesh,
    update(state) { if (state && state.camera) mesh.position.copy(state.camera.position); },
    setDisc(on) { own.uDisc.value = on ? 1 : 0; },
    setClouds(v) { own.uClouds.value = v; },
  };
}
