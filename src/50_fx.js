// ─────────────────────────────────────────────────────────────────────────────
// 50_fx.js — flame, smoke and vapour visuals.
//
// Drawing only. The flames come from an Euler solution (49_jets.js), the smoke
// from the recorded tracers of a lattice Boltzmann flow; the start-up flare and
// the venting are shaped by hand. Nothing is stepped while the film plays: every
// moving thing is a function of timeline time or of the values handed to
// plume.set(), so the picture at time t is the same, whichever way one scrubs.
//
//   createFX(ctx, opts) -> { world, light, createPlume(ship, opts), update(state), hide() }
//
// opts (all optional) point the same effects at another vehicle and timeline: choreo, T, home (body centre on the
// arms), engineY, plumeMax, vents ([x, y, z] offsets from home), gas and id (createGas() and which chapter's smoke), and light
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
  // The flame itself is the Euler solution drawn by 49_jets.js; what is left here is the flare of an engine lighting up.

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
  //   opts.look: colour of the flame, see 49_jets.js; opts.flame: false leaves only the flare; opts.gain: brightness factor.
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

    const own = {
      uAnchors: { value: anchors },
      uThrottle: { value: new THREE.Vector3(0, 0, 0) },
      uStartup: { value: new THREE.Vector3(0, 0, 0) },
      uGimbalSC: { value: new THREE.Vector2(0, 1) },
      uTimeP: { value: 0 },
    };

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

    const spots = [0, 1, 2].map((i) => new THREE.Vector3(a[3 * i], a[3 * i + 1], a[3 * i + 2])), jet = { throttle: [0, 0, 0], level: 1 };
    const flame = po.flame === false || !opts.gas ? { mesh: new THREE.Group(), set() {} } : opts.gas.jets({ anchors: spots, look: po.look, lite, gain: po.gain });

    const flare = new THREE.Mesh(getFlareGeometry(lite), flareMat);
    flare.name = 'fxStartupFlare';
    flare.frustumCulled = false;
    flare.renderOrder = TUNE.renderOrderFlare;
    flare.visible = false;

    group.add(flame.mesh, flare);

    const inFlare = (p) => p > 0.0005 && p < 0.9995;

    // look: [dense, ship], see uLook in 49_jets.js; a dense bundle is drawn as one by the host, so these jets fade as it takes over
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
      jet.throttle = [tv.x, tv.y, tv.z]; jet.gimbal = params.gimbal; jet.time = own.uTimeP.value; jet.look = params.look; jet.level = params.look ? 1 - params.look[0] : 1;
      flame.set(jet);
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

    // venting after the catch: looping emitters on the tower side of the hull.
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
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(HOME.x, 80, HOME.z), 6000);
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

  // ── the smoke of the engines: tracers carried by the lattice Boltzmann flow (gas/lbm_smoke.c) ──
  // Each tracer stands for a mass of mist, dust or exhaust. Its place, spread and what is left of it were recorded every quarter
  // second; between two records it follows a smooth curve. How solid it looks follows from its mass over the area it covers.
  const SMOKE_VS = /* glsl */`
attribute vec4 aC;         // centre, diameter
attribute vec4 aS;         // opacity, seed, age 0..1, kind
uniform vec3 uFlamePos, uSunDir;
uniform float uFlameI;
varying vec2 vUv, vDisk;
varying vec4 vCol, vPar, vFlameV;
varying vec3 vSunV, vUpV, vEnv;
${FOG}
void main() {
  vec4 mvc = viewMatrix * vec4(aC.xyz, 1.0), mv = mvc;
  float nearK = smoothstep(0.35, 1.3, -mvc.z / aC.w), a = aS.x * nearK, rot = aS.y * 6.28318 + aS.z * (fract(aS.y * 7.7) - 0.5) * 2.0;
  vDisk = position.xy; vUv = vec2(vDisk.x * cos(rot) - vDisk.y * sin(rot), vDisk.x * sin(rot) + vDisk.y * cos(rot));
  vec2 off = vDisk * (aC.w * 0.5 * step(0.002, a)); mv.xy += off;
  vec3 c = aS.w < 0.5 ? vec3(0.90, 0.90, 0.91) : aS.w < 1.5 ? vec3(0.70, 0.64, 0.55) : aS.w < 2.5 ? vec3(0.68, 0.67, 0.68) : mix(vec3(0.85, 0.48, 0.22), vec3(0.56, 0.54, 0.53), smoothstep(0.0, 0.05, aS.z));
  vCol = vec4(c, a); vPar = vec4(0.35 * aS.z, aS.y * 10.0, 0.05, aS.w > 2.5 ? 2.2 * exp(-12.0 * aS.z) : 0.0);
  vSunV = (viewMatrix * vec4(uSunDir, 0.0)).xyz; vUpV = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  vec3 toF = (viewMatrix * vec4(uFlamePos, 1.0)).xyz - mvc.xyz; float d2 = dot(toF, toF);
  vFlameV = vec4(toF / sqrt(d2 + 0.0001), uFlameI * 6000.0 / (d2 + 625.0));
  vEnv = vec3(fogFactor(length(mvc.xyz)), aC.y + viewMatrix[1][0] * off.x + viewMatrix[1][1] * off.y, aS.w < 0.5 ? 0.45 : 0.85);
  gl_Position = projectionMatrix * mv;
}`;
  const EXTINCTION = [90, 45, 85, 18];                                          // m2 per kg: how much a kilogram of each kind hides (assumed)
  const PARTS = 4, WIDE = 1.55;                                                 // a tracer is drawn as a few puffs strewn over the width it has spread to; the puff of lighting up spreads faster than the 4 m grid can show
  let smoke = null;
  function buildSmoke(d) {
    const n = d.n, N = n * PARTS, c = new THREE.InstancedBufferAttribute(new Float32Array(4 * N), 4), a = new THREE.InstancedBufferAttribute(new Float32Array(4 * N), 4);
    c.setUsage(THREE.DynamicDrawUsage); a.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.setAttribute('aC', c); g.setAttribute('aS', a);
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial(Object.assign({ name: 'lbmSmoke', uniforms: { ...ctx.shared, uNoise: { value: getNoiseTexture() }, uFlamePos, uFlameI }, vertexShader: SMOKE_VS, fragmentShader: PART_FS }, BLEND_PREMULT)));
    mesh.name = 'lbmSmoke'; mesh.frustumCulled = false; mesh.renderOrder = TUNE.renderOrderSmoke; world.add(mesh);
    const at = new Float32Array(3 * N), depth = new Float32Array(N), alpha = new Float32Array(N), size = new Float32Array(N), order = [];
    const strew = new Float32Array(3 * N), part = (i, k) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
    for (let q = 0; q < N; q++) { const z = 2 * part(q, 1) - 1, h = 6.28318 * part(q, 2), r = 0.42 * Math.cbrt(part(q, 3)), w = Math.sqrt(1 - z * z); strew[3 * q] = r * w * Math.cos(h); strew[3 * q + 1] = 0.7 * r * z; strew[3 * q + 2] = r * w * Math.sin(h); }
    const hermite = (p0, p1, p2, p3, f) => p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
    return { mesh, set(t, camera) {
      if (camera) camera.updateMatrixWorld();
      const e = camera ? camera.matrixWorldInverse.elements : null, K = d.samples, x = Math.min(Math.max(t, 0) / d.every, K - 1.001), k = Math.floor(x), f = x - k; order.length = 0;
      for (let i = 0; i < n; i++) {
        const born = Math.ceil(d.birth[i] / d.every), o = i * K; if (t < born * d.every || d.mass[o + k] < 0.012) continue;
        const k0 = o + Math.max(born, k - 1), k1 = o + k, k2 = o + k + 1, k3 = o + Math.min(K - 1, k + 2), kind = +d.kind[i];
        const D = Math.max(1, d.size[k1] + (d.size[k2] - d.size[k1]) * f) * WIDE * (kind === 3 ? 1.2 + 0.3 * Math.min(t - d.birth[i], 6) : 1), m = d.kg[i] * (d.mass[k1] + (d.mass[k2] - d.mass[k1]) * f), P = 0.72 * D;
        const tau = 1.9 * EXTINCTION[kind] * m / PARTS / (P * P), al = 0.6 * (1 - Math.exp(-tau)) * sat((t - d.birth[i]) / 0.6);   // 1.9 = 1.5 / (pi/4): the middle of a puff is thicker than its mean
        for (let s = 0; s < PARTS; s++) {
          const q = i * PARTS + s;
          for (let w = 0; w < 3; w++) at[3 * q + w] = hermite(d.pos[3 * k0 + w], d.pos[3 * k1 + w], d.pos[3 * k2 + w], d.pos[3 * k3 + w], f) + strew[3 * q + w] * D;
          at[3 * q + 1] = Math.max(at[3 * q + 1], 0.18 * P); size[q] = P * (0.8 + 0.4 * part(q, 4)); alpha[q] = al;
          depth[q] = e ? e[2] * at[3 * q] + e[6] * at[3 * q + 1] + e[10] * at[3 * q + 2] : 0; order.push(q);
        }
      }
      order.sort((p, q) => depth[p] - depth[q] || p - q);                                  // far ones first
      order.forEach((q, j) => {
        const i = (q / PARTS) | 0;
        c.array[4 * j] = at[3 * q]; c.array[4 * j + 1] = at[3 * q + 1]; c.array[4 * j + 2] = at[3 * q + 2]; c.array[4 * j + 3] = size[q];
        a.array[4 * j] = alpha[q]; a.array[4 * j + 1] = (q * 0.61803) % 1; a.array[4 * j + 2] = sat((t - d.birth[i]) / 20); a.array[4 * j + 3] = +d.kind[i];
      });
      g.instanceCount = order.length; mesh.visible = order.length > 0; c.needsUpdate = a.needsUpdate = true;
    } };
  }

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
    if (!smoke && opts.gas && opts.gas.smoke(opts.id)) smoke = buildSmoke(opts.gas.smoke(opts.id));
    if (smoke) smoke.set(t, state && state.camera);
  }

  // while another vehicle has the stage: its own effects drive the shared light
  function hide() { particles.visible = false; if (smoke) smoke.mesh.visible = false; }

  return { world, light, createPlume, update, hide };
}
