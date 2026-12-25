// ─────────────────────────────────────────────────────────────────────────────
// 49_jets.js — the burning exhaust, drawn from a solution of the compressible Euler equations.
//
//   createGas(ctx, film) -> { loaded, jets(opts), smoke(id) }
//     jets({ anchors, fields, look, lite, gain }) -> { mesh, set({ throttle, gimbal, time, look, level }) }
//     smoke(id) -> tracer histories of a chapter for 50_fx.js, or null
//
// gas/euler_jet.c gives, for an engine (or a ring-shaped bundle of them), the mean temperature, heat release and glow of
// the gas over distance from the axis and from the nozzle. Here each jet is a cylinder; every pixel follows its line of
// sight through that field and adds up the light. Where the shock cells stand, how wide and how long the flame is, comes
// from the solution; the colour given to each kind of light is matched to the footage. Three thrust levels were solved for
// a single engine, and the picture is blended between the two nearest.
// ─────────────────────────────────────────────────────────────────────────────
function createGas(ctx, film) {
  const { THREE } = ctx, SINGLE = ['low', 'half', 'high'];
  const F = film ? film.jets.fields : {}, NT = film ? film.jets.names.length : 1;
  const atlas = new THREE.Texture();
  atlas.minFilter = atlas.magFilter = THREE.LinearFilter; atlas.generateMipmaps = false; atlas.colorSpace = THREE.NoColorSpace; atlas.flipY = false;
  const wait = [], histories = {};
  if (film) wait.push(new Promise((done) => { const img = new Image(); img.onerror = done; img.onload = () => { atlas.image = img; atlas.needsUpdate = true; done(); }; img.src = film.jets.png; }));

  const VS = /* glsl */`
attribute vec3 aAnchor;
attribute float aThr;
uniform vec2 uSize;        // radius and length of the solved box (m)
uniform vec2 uGimbalSC;
uniform float uHull;       // the share of that radius the flame really fills
varying vec3 vP, vCam, vUp;
varying vec4 vInfo;        // thrust, seed, height of the nozzle above ground, haze between here and the eye
${ctx.glsl.fog}
void main() {
  vec3 ax = vec3(uGimbalSC.x, -uGimbalSC.y, 0.0), ux = vec3(uGimbalSC.y, uGimbalSC.x, 0.0);
  float lit = step(0.004, aThr);
  vP = vec3(position.x * uSize.x * uHull, position.z * uSize.x * uHull, -position.y * uSize.y) * lit;      // x, z across the jet, then along it
  vec3 lp = aAnchor + ux * vP.x + vec3(0.0, 0.0, vP.y) + ax * vP.z;
  mat3 m = mat3(modelMatrix);
  vec3 c = (cameraPosition - modelMatrix[3].xyz) * m - aAnchor, up = vec3(0.0, 1.0, 0.0) * m;
  vCam = vec3(dot(c, ux), c.z, dot(c, ax)); vUp = vec3(dot(up, ux), up.z, dot(up, ax));
  vec4 wp = modelMatrix * vec4(lp, 1.0);
  vInfo = vec4(aThr, dot(aAnchor, vec3(3.1, 0.0, 5.7)), (modelMatrix * vec4(aAnchor, 1.0)).y, 1.0 - fogFactor(length((modelMatrix * vec4(aAnchor + ax * 8.0, 1.0)).xyz - cameraPosition)));
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
  const FS = /* glsl */`
uniform sampler2D uAtlas;
uniform vec2 uSize, uGimbalSC, uLook;     // uLook: 1 a dense sooty bundle, 1 the ship's violet
uniform float uHull, uTiles, uTimeP, uGain, uVacuum, uPath;     // uPath: evens out how much deeper a bundle is than one jet
uniform vec3 uTile, uLevel;               // the solved levels: tile numbers and thrusts
varying vec3 vP, vCam, vUp;
varying vec4 vInfo;
${ctx.glsl.noise}
vec3 tile(float k, vec2 q) { return texture2D(uAtlas, vec2((k + clamp(q.x, 0.004, 0.992)) / uTiles, clamp(q.y, 0.002, 0.998))).rgb; }
void main() {
  float thr = vInfo.x;
  if (thr < 0.004) discard;
  vec3 rd = normalize(vP - vCam);
  // the stretch of the line of sight inside the solved box
  float a = max(dot(rd.xy, rd.xy), 1e-6), b = dot(vCam.xy, rd.xy), c = dot(vCam.xy, vCam.xy) - uSize.x * uSize.x * uHull * uHull, h = sqrt(max(b * b - a * c, 0.0));
  float z0 = -vCam.z / rd.z, z1 = (uSize.y - vCam.z) / rd.z;
  float t0 = max(max((-b - h) / a, min(z0, z1)), 0.0), t1 = min((-b + h) / a, max(z0, z1));
  float drop = dot(rd, vUp), floorT = (0.3 - vInfo.z - dot(vCam, vUp)) / (abs(drop) < 1e-4 ? 1e-4 : drop);
  if (drop < 0.0) t1 = min(t1, floorT);                                       // nothing shows below the ground
  if (t1 <= t0) discard;
  // samples crowd around the point nearest the axis, where the jet is
  float tc = clamp(-b / a, t0, t1), jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uTimeP * 7.13);
  float lo = -pow((tc - t0) / max(t1 - t0, 1e-3), 0.4), hi = pow((t1 - tc) / max(t1 - t0, 1e-3), 0.4), L = t1 - t0;
  float w = clamp((thr - uLevel.x) / max(uLevel.y - uLevel.x, 1e-3), 0.0, 1.0), k0 = uTile.x, k1 = uTile.y;
  if (thr > uLevel.y && uLevel.z > uLevel.y) { w = clamp((thr - uLevel.y) / (uLevel.z - uLevel.y), 0.0, 1.0); k0 = uTile.y; k1 = uTile.z; }
  vec3 sum = vec3(0.0);                                                       // glow, burning, hot gas
  for (int i = 0; i < STEPS; i++) {
    float s = mix(lo, hi, (float(i) + 0.2 + 0.6 * jit) / float(STEPS)), m = abs(s), t = tc + sign(s) * pow(m, 2.5) * L;
    vec3 p = vCam + rd * t;
    vec2 q = vec2(length(p.xy) / uSize.x, p.z / uSize.y);
    vec3 f = mix(tile(k0, q), tile(k1, q), w); f.xy *= f.xy;
    float edge = (1.0 - smoothstep(0.45, 0.99, q.y)) * (1.0 - smoothstep(0.8 * uHull, uHull, q.x)) * mix(1.0, smoothstep(-0.03, 0.03, q.y), uLook.x);      // the lips of a bundle would else bloom into a bar
    sum += vec3(f.x, f.y, smoothstep(mix(0.30, 0.16, uLook.x), mix(0.72, 0.56, uLook.x), f.z)) * (uPath * edge * 2.5 * pow(m, 1.5) * L * (hi - lo) / float(STEPS));
  }
  vec3 pc = vCam + rd * tc; float far = pc.z / uSize.y;
  float dense = uLook.x, ship = uLook.y;
  // the solution is a time mean; the churning of the real thing is put back as noise that rides downstream
  float n = 0.6 * vnoise3(vec3(pc.xy * 0.55, pc.z * 0.16 - uTimeP * 15.0) + vInfo.y) + 0.4 * vnoise3(vec3(pc.xy * 1.3, pc.z * 0.42 - uTimeP * 21.0) - vInfo.y);
  float churn = mix(1.0, 0.45 + 1.1 * n, mix(0.45, 0.95, dense) * smoothstep(0.02, 0.35, far) * (1.0 - 0.7 * uVacuum));
  vec3 cGlow = mix(mix(vec3(1.0, 0.50, 0.24), vec3(1.0, 0.42, 0.34), ship), vec3(1.0, 0.60, 0.22), dense);
  vec3 cBurn = mix(mix(vec3(0.20, 0.36, 1.0), vec3(0.66, 0.30, 1.0), ship), vec3(1.0, 0.44, 0.10), dense);
  vec3 cCore = mix(mix(vec3(0.42, 0.62, 1.0), vec3(0.86, 0.56, 1.0), ship), vec3(1.0, 0.66, 0.28), dense);
  cBurn = mix(cBurn, vec3(0.45, 0.50, 1.0), uVacuum); cCore = mix(cCore, vec3(0.62, 0.66, 1.0), uVacuum);
  cGlow = mix(cGlow, vec3(0.62, 0.70, 1.0) * 2.4, uVacuum);
  float cold = 1.0 - smoothstep(0.05, 0.32, thr);                              // an engine starting or dying burns orange
  cBurn = mix(cBurn, vec3(1.0, 0.36, 0.08), cold); cCore = mix(cCore, vec3(1.0, 0.55, 0.20), cold);
  vec3 col = cGlow * (sum.x * mix(GLOW_FEW, GLOW_MANY, dense)) + cBurn * (sum.y * mix(BURN_FEW, BURN_MANY, dense)) + cCore * (sum.z * mix(CORE_FEW, CORE_MANY, dense));
  // the soot of a bundle hides what is behind it; the flame of a few engines is all but clear
  float seen = churn * smoothstep(0.0, 0.25, thr), cover = (1.0 - exp(-(sum.x * 1.6 + sum.y * 1.2 + sum.z * 0.9) * seen)) * mix(0.18, 0.92, dense) * (1.0 - uVacuum) * min(uGain, 1.0) * vInfo.w;
  gl_FragColor = vec4(max(col, 0.0) * (seen * uGain * vInfo.w), cover);
}`;

  const hull = {};
  // opts.fields: names of solved cases, by rising thrust; the default is the single engine
  function jets(o) {
    const names = (o.fields || SINGLE).filter((n) => F[n]), n = o.anchors.length, none = { mesh: new THREE.Group(), set() {} };
    if (!names.length) return none;
    const f0 = F[names[0]], at = (k) => F[names[Math.min(k, names.length - 1)]];
    const base = hull.g || (hull.g = new THREE.CylinderGeometry(1.06, 1.06, 1, 14, 1).translate(0, -0.5, 0));
    const g = new THREE.InstancedBufferGeometry(); g.index = base.index; g.setAttribute('position', base.attributes.position); g.instanceCount = n;
    const thr = new THREE.InstancedBufferAttribute(new Float32Array(n), 1); thr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(new Float32Array(o.anchors.flatMap((a) => [a.x, a.y, a.z])), 3)); g.setAttribute('aThr', thr);
    const u = {
      uFogColor: ctx.shared.uFogColor, uFogDensity: ctx.shared.uFogDensity, uAtlas: { value: atlas }, uTiles: { value: NT }, uSize: { value: new THREE.Vector2(f0.r, f0.z) },
      uTile: { value: new THREE.Vector3(at(0).tile, at(1).tile, at(2).tile) }, uLevel: { value: new THREE.Vector3(at(0).throttle, at(1).throttle, at(2).throttle) },
      uGimbalSC: { value: new THREE.Vector2(0, 1) }, uLook: { value: new THREE.Vector2(...(o.look || [0, 1])) }, uTimeP: { value: 0 }, uGain: { value: o.gain || 1 }, uVacuum: { value: f0.space ? 1 : 0 }, uHull: { value: f0.space ? 1 : 0.5 }, uPath: { value: 1 / Math.sqrt(f0.engines) },
    };
    const mat = new THREE.ShaderMaterial({
      name: 'eulerJet', uniforms: u, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, side: THREE.FrontSide, fog: false, toneMapped: false,
      defines: { STEPS: o.lite ? 10 : ctx.quality && ctx.quality.tier === 'low' ? 12 : 22, GLOW_FEW: '0.45', GLOW_MANY: '2.6', BURN_FEW: '1.5', BURN_MANY: '0.22', CORE_FEW: '0.6', CORE_MANY: '1.7' },
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const mesh = new THREE.Mesh(g, mat); mesh.name = 'eulerJets'; mesh.frustumCulled = false; mesh.renderOrder = 50; mesh.visible = false;
    const cam = new THREE.Vector3(), mid = o.anchors.reduce((s, a) => s.add(a), new THREE.Vector3()).divideScalar(n);
    mesh.onBeforeRender = (r, s, camera) => {                                  // from inside the box its near faces cannot be seen: draw the far ones
      cam.setFromMatrixPosition(camera.matrixWorld); mesh.worldToLocal(cam).sub(mid);
      const inside = cam.y < 1 && cam.y > -f0.z - 1 && Math.hypot(cam.x, cam.z) < f0.r * 1.1 + 3;
      const side = inside ? THREE.BackSide : THREE.FrontSide; if (mat.side !== side) { mat.side = side; mat.depthTest = !inside; mat.needsUpdate = true; }
    };
    return {
      mesh,
      set(p) {
        const level = p.level === undefined ? 1 : p.level; let on = false;
        for (let i = 0; i < n; i++) { const v = Math.max(0, Math.min(1, p.throttle[i] || 0)); if (thr.array[i] !== v) { thr.array[i] = v; thr.needsUpdate = true; } on = on || v > 0.004; }
        mesh.visible = on && level > 0.004; u.uGain.value = (o.gain || 1) * level;
        if (p.look) u.uLook.value.set(p.look[0], p.look[1]);
        const a = Math.max(-0.6, Math.min(0.6, p.gimbal || 0)); u.uGimbalSC.value.set(Math.sin(a), Math.cos(a)); u.uTimeP.value = p.time || 0;
      },
    };
  }

  // ── the smoke: where the lattice flow carried its tracers, unpacked once ──
  for (const [id, s] of Object.entries(film ? film.smoke : {})) wait.push((async () => {
    const bytes = Uint8Array.from(atob(s.gz), (c) => c.charCodeAt(0));
    const raw = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const N = s.n, K = s.samples, NK = N * K, pos = new Float32Array(NK * 3), size = new Float32Array(NK), mass = new Float32Array(NK);
    for (let c = 0; c < 3; c++) for (let i = 0; i < N; i++) {                   // stored as differences from sample to sample
      let v = 0;
      for (let k = 0; k < K; k++) { const j = c * NK + i * K + k; let d = raw[j] | (raw[3 * NK + j] << 8); if (d > 32767) d -= 65536; v += d; pos[3 * (i * K + k) + c] = v * s.step; }
    }
    for (let j = 0; j < NK; j++) { size[j] = raw[6 * NK + j] * 0.6; mass[j] = raw[7 * NK + j] / 255; }
    histories[id] = { ...s, gz: null, pos, size, mass };
  })().catch((e) => console.error('[cine] smoke of ' + id + ' could not be unpacked:', e)));

  return { loaded: Promise.all(wait), jets, smoke: (id) => histories[id] || null };
}
