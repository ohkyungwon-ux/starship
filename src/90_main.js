// ─────────────────────────────────────────────────────────────────────────────
// 90_main.js — start-up, the frame loop and the on-screen controls.
// ─────────────────────────────────────────────────────────────────────────────

function showFatal(text) {
  const f = document.getElementById('fatal');
  if (!f) return;
  document.getElementById('fatalText').textContent = text;
  f.hidden = false;
  const l = document.getElementById('loading');
  if (l) l.hidden = true;
}

async function boot() {
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), canvas = $('view');
  try { document.documentElement.lang = 'ko'; } catch (_) {}

  // ── renderer ──────────────────────────────────────────────────────────────
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
  } catch (e) {
    console.error(e);
    showFatal('이 브라우저나 기기에서는 WebGL 2를 쓸 수 없어 3D 장면을 그릴 수 없습니다.');
    return;
  }
  renderer.setPixelRatio(1);                      // sizes are managed here, in device pixels
  renderer.toneMapping = THREE.NoToneMapping;     // the post module tone-maps
  renderer.setClearColor(0x000000, 1);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  const ctx = createContext(THREE, renderer, scene);
  scene.fog = new THREE.FogExp2(ctx.fog.color, ctx.fog.density);

  // the sun: one directional light, matching ctx.light.sunColor, whose shadow map covers the tower in play and its pad
  const SUN = ctx.light.sunColor.r, SHADOW_HALF = 250;
  const sun = new THREE.DirectionalLight(ctx.light.sunColor.clone().multiplyScalar(1 / SUN), Math.PI * SUN);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  sun.castShadow = true; sun.shadow.mapSize.setScalar(ctx.quality.tier === 'low' ? 2048 : 4096);
  Object.assign(sun.shadow.camera, { left: -SHADOW_HALF, right: SHADOW_HALF, top: SHADOW_HALF, bottom: -SHADOW_HALF, near: 100, far: 1700 });
  sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.12;
  ctx.shared.uShadowMat.value = sun.shadow.matrix;
  scene.add(sun, sun.target);

  const choreo = createChoreo(ctx);
  ctx.choreo = choreo;
  const END = choreo.duration;
  const E = choreo.exposureTimes;

  // ── modules (each one is optional: a failure leaves a gap, not a blank page) ──
  const problems = [];
  const safe = (name, make, fallback) => {
    try { return make(); } catch (e) { console.error('[cine] ' + name + ' failed:', e); problems.push(name); return fallback; }
  };
  const grp = () => new THREE.Group();
  const stubShip = () => ({
    group: grp(), setFlaps() {}, setGlow() {}, nozzleRadius: 0.65,
    engineAnchors: [0, 1, 2].map((i) => new THREE.Vector3(0.95 * Math.sin(i * 2.0944), C.SHIP.engineY, 0.95 * Math.cos(i * 2.0944))),
  });
  const stubPlume = () => ({ group: grp(), set() {} });
  const fallbackPost = {
    params: {}, setSize() {},
    render(sc, cam, o) {
      renderer.setRenderTarget(null);
      renderer.setViewport(o.x, o.y, o.w, o.h); renderer.setScissor(o.x, o.y, o.w, o.h); renderer.setScissorTest(true);
      renderer.render(sc, cam);
      renderer.setScissorTest(false);
    },
  };

  const sky = safe('sky', () => createSky(ctx), { mesh: grp(), update() {} });
  const ground = safe('ground', () => createGround(ctx), { group: grp(), update() {} });
  const site = safe('site', () => createSite(ctx), { group: grp(), setArms() {}, update() {} });
  const ship = safe('ship', () => createShip(ctx), null) || stubShip();
  const gas = safe('gas', () => createGas(ctx, GAS_FILM), { loaded: Promise.resolve(), jets: () => ({ mesh: grp(), set() {} }), smoke: () => null });
  const fx = safe('fx', () => createFX(ctx, { gas, id: 'ship' }), { world: grp(), createPlume: stubPlume, update() {}, hide() {} });
  const plume = safe('plume', () => fx.createPlume(ship), null) || stubPlume();
  const post = safe('post', () => createPost(ctx), fallbackPost);
  const audio = safe('audio', () => createAudio(ctx), { enable() {}, disable() {}, isEnabled: () => false, update() {}, setTimeline() {} });

  // the booster and its catch at tower B, on a timeline of its own (06_booster_choreo.js)
  const BT = C.BOOSTER.T;
  const boosterChoreo = createBoosterChoreo(ctx);
  const booster = safe('booster', () => createBooster(ctx), null) || {
    group: grp(), setFins() {}, setGlow() {}, nozzleRadius: 0.6, engineAnchors: ship.engineAnchors, midAnchors: null, outerAnchors: null,
  };
  const boosterFx = safe('booster fx', () => createFX(ctx, {
    choreo: boosterChoreo, T: BT, home: new THREE.Vector3(C.TOWER_B.x + C.CATCH.x, C.TOWER_B.armTopY - C.BOOSTER.catchPinY, C.TOWER_B.z),
    engineY: C.BOOSTER.engineY, plumeMax: C.BOOSTER.plumeMax, vents: [[4.7, 30, 0], [4.7, -27, 1.5]], gas, id: 'booster', light: fx.light,
  }), { world: grp(), createPlume: stubPlume, update() {}, hide() {} });
  // Thirteen or more engines burn as one dense bundle, solved and drawn as such; once only a few are left, each has a jet of its own.
  // Flame looks [dense bundle, ship], see 49_jets.js.
  const LOOK_MANY = [1, 0], LOOK_FEW = [0, 0], look = [1, 0], onAxis = [new THREE.Vector3(0, C.BOOSTER.engineY, 0)];
  const jetPlume = (from, anchors, flame) => {
    const pl = from.createPlume({ engineAnchors: anchors }, { flame, look: LOOK_MANY });
    booster.group.add(pl.group); return pl;
  };
  const bundle = (field) => { const j = gas.jets({ anchors: onAxis, fields: [field], look: LOOK_MANY }); booster.group.add(j.mesh); return j; };
  const thirteen = safe('booster bundle', () => bundle('thirteen'), { mesh: grp(), set() {} }), all33 = safe('launch bundle', () => bundle('all'), { mesh: grp(), set() {} });
  const bundleSet = { throttle: [0], gimbal: 0, time: 0, level: 1 };
  const ringOf3 = (list, k) => [0, 1, 2].map((j) => list[Math.min(list.length - 1, 3 * k + j)]);
  const boosterPlumes = safe('booster plume', () => {
    const list = [jetPlume(boosterFx, booster.engineAnchors, true)];
    for (let k = 0; booster.midAnchors && k < 4; k++) list.push(jetPlume(boosterFx, ringOf3(booster.midAnchors, k), true));
    return list;
  }, []);

  // the launch: all 33 engines, in twelve such plumes, and a cloud off mount A
  const LT = C.FLIGHT.LAUNCH, launchChoreo = createLaunchChoreo();
  const launchFx = safe('launch fx', () => createFX(ctx, {
    choreo: launchChoreo, T: LT, engineY: C.BOOSTER.engineY, plumeMax: 125, gas, id: 'launch', light: fx.light,
  }), { world: grp(), createPlume: stubPlume, update() {}, hide() {} });
  if (launchFx.world.userData) launchFx.world.userData.engineLightPeak = 4.5e4;
  // chapters 2 and 4: far above the site (47_space.js)
  const space = safe('space', () => createSpace(ctx), { world: grp(), update() {} });
  const noFlame = { group: grp(), set() {} };
  const vacuumJet = (field, group, at) => safe('vacuum jet', () => { const j = gas.jets({ anchors: [at], fields: [field], look: LOOK_FEW }); group.add(j.mesh); return j; }, noFlame);
  const vacBooster = vacuumJet('space_three', booster.group, onAxis[0]), vacShip = vacuumJet('space_three', ship.group, new THREE.Vector3(0, C.SHIP.engineY, 0)), vacOne = vacuumJet('space_one', ship.group, ship.engineAnchors[0]);
  const plasma = safe('plasma', () => createPlasma(ctx), noFlame), payload = safe('payload', () => createPayload(ctx), noFlame);
  ship.group.add(plasma.group, payload.group);

  // image-based light: the sky dome, captured once for each position of the sun; the sun itself is left to the directional light
  const envs = {};
  function captureSky(id) {
    if (envs[id] !== undefined) return envs[id];
    envs[id] = null;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(), back = sky.mesh.parent;
      sky.mesh.position.set(0, 0, 0); sky.mesh.visible = true; if (sky.setDisc) sky.setDisc(false);
      envScene.add(sky.mesh);
      envs[id] = pmrem.fromScene(envScene, 0, 0.5, 5000).texture;
      if (sky.setDisc) sky.setDisc(true);
      if (back) back.add(sky.mesh);
      pmrem.dispose();
    } catch (e) { console.error('[cine] environment light failed:', e); problems.push('environment'); }
    return envs[id];
  }
  // where the sun stands in a chapter, and which tower its shadows are drawn around
  let litFor = '';
  function lightFor(id) {
    if (litFor === id) return;
    litFor = id;
    ctx.light.sunDir.fromArray(C.SUN[id] || C.SUN.space).normalize();
    if (sky.setClouds) sky.setClouds(id === 'launch' ? 0.15 : 1);
    const at = id === 'booster' ? C.TOWER_B : C.TOWER_A;
    sun.target.position.set(at.x + 13, 70, at.z);
    sun.position.copy(ctx.light.sunDir).multiplyScalar(900).add(sun.target.position);
    scene.environment = captureSky(C.SUN[id] ? id : 'launch');
  }
  lightFor('ship');

  scene.add(sky.mesh, space.world, ground.group, site.group, ship.group, fx.world, booster.group, boosterFx.world, launchFx.world);
  for (const g of [site.group, ship.group, booster.group]) g.traverse((o) => {
    if (o.isMesh && o.material && o.material.isMeshStandardMaterial && !o.material.transparent) o.castShadow = o.receiveShadow = true;
  });
  space.world.visible = false;
  ship.group.add(plume.group);

  // the earlier exposures, for the multi-exposure composite (the live vehicle is the fifteenth)
  const ghosts = [];
  for (let k = 0; k < choreo.exposureCount - 1; k++) {
    const g = safe('exposure copy', () => createShip(ctx, { lite: true }), null);
    if (!g) break;
    const p = choreo.sample(E[k]);
    g.group.position.copy(p.pos); g.group.quaternion.copy(p.quat);
    g.setFlaps(p.flaps.fwd, p.flaps.aft);
    const gp = safe('exposure flame', () => fx.createPlume(g, { lite: true }), null);
    if (gp) { g.group.add(gp.group); gp.set({ throttle: p.throttle.slice(), startup: p.startup.slice(), gimbal: p.gimbal, time: E[k] }); }
    g.group.visible = false;
    scene.add(g.group);
    ghosts.push({ group: g.group, t: E[k] });
  }

  const cams = createCameras(ctx, choreo);

  // ── the five chapters, in the order of the flight ─────────────────────────
  // Each has its own timeline, cameras and captions; the vehicles, site, sky, sound and controls are shared.
  // `choreo`, `cams`, `pose` and END below belong to the ship's catch, `ch` is whichever chapter is on screen.
  // clock: seconds after liftoff at a moment of the chapter (SpaceX's published times); card: what the screen says before it.
  const pose = choreo.newPose();
  const stagingChoreo = createStagingChoreo(), entryChoreo = createEntryChoreo();
  const G_STACK = 'M17 1 C18.6 3 19 5 19 7 L19 33 L15 33 L15 7 C15 5 15.4 3 17 1 Z';
  const G_BOOSTER = 'M14.5 3 L19.5 3 L19.5 31 L14.5 31 Z M12 6 L14.5 6 L14.5 7.2 L12 7.2 Z M19.5 6 L22 6 L22 7.2 L19.5 7.2 Z';
  const G_SHIP = 'M17 4 C19.4 7 20 9.5 20 12 L20 27 L14 27 L14 12 C14 9.5 14.6 7 17 4 Z';
  const km = (v) => (v / 1000).toFixed(v < 1e5 ? 1 : 0) + ' km', kms = (v) => (v < 1000 ? Math.round(v) + ' m/s' : (v / 1000).toFixed(2) + ' km/s');
  const deg = (v) => Math.round(v / DEG) + '°';
  const LA = launchChoreo.assumed, LP = launchChoreo.published;
  const chapter = (id, choreo, cameras, T, rest) => ({ id, choreo, T, cams: cameras ? createCameras(ctx, choreo, cameras) : cams, pose: cameras ? choreo.newPose() : pose, end: choreo.duration, clock: chapterClock(id, choreo), ...rest });
  const CH = {
    launch: chapter('launch', launchChoreo, LAUNCH_CAMERAS, LT, {
      sub: '1장 · 1번 타워에서 발사, 속도는 계산값', glyph: G_STACK,
      captions: {
        count: ['발사 준비', '부스터 위에 우주선을 얹은 124.4 m 통합 발사체입니다.'],
        ignition: ['점화', '부스터 엔진 서른세 기가 가운데부터 켜집니다.'],
        liftoff: ['이륙', '벌린 두 팔 사이로 타워를 벗어납니다.'],
        climb: ['상승', '바다 쪽으로 조금씩 기울입니다.'],
        away: ['바다 위로', '58초쯤 공기 압력이 가장 큰 구간을 지납니다.'],
      },
      panel: {
        steps: [[0, '발사 준비', '33기 점화 전'], [LT.IGNITE, '점화', '가운데 3기, 안쪽 10기, 바깥 20기'], [LT.LIFTOFF, '이륙', '33기 모두 연소'], [16, '기울이기', '바다 쪽으로'], [29, '바다 위로', '고도 1.5 km 위']],
        rows: [['고도 (노즐 끝)', (p) => (p.altitude < 1000 ? Math.round(p.altitude) + ' m' : km(p.altitude))], ['속도', (p) => kms(p.speed)], ['기울기 (수직 기준)', (p) => (90 - p.angle / DEG).toFixed(1) + '°'],
          ['엔진', (p) => p.lit + '기'], ['질량', (p) => Math.round(launchChoreo.massAt(p.t) / 1000).toLocaleString() + ' t'], ['추력 대 무게', (p) => (p.lit < 33 ? '–' : (LP.thrust / 9.81 / launchChoreo.massAt(p.t)).toFixed(2))]],
        note: '속도와 고도는 공개된 추력 8,240 tf와 추진제 3,650 + 1,600 t으로 계산했습니다. 빈 무게와 화물 ' + LA.dry / 1000 + ' t, 비추력 ' + LA.isp + '초, 항력 계수 ' + LA.cd + '는 가정값이고, 기울이는 각도는 정해 둔 것입니다.',
      },
    }),
    staging: chapter('staging', stagingChoreo, STAGING_CAMERAS, C.FLIGHT.STAGING, {
      space: true, sub: '2장 · 단 분리, 움직임은 연출값', glyph: G_BOOSTER, card: ['이륙 2분 12초 뒤', '하늘이 검어지는 높이에서 두 단이 갈라집니다.'],
      captions: {
        ascent: ['상승 끝 무렵', '엔진 서른세 기로 우주 가까이 올라왔습니다.'],
        meco: ['부스터 감속', '가운데 세 기만 남기고 끕니다.'],
        hot: ['핫스테이징', '붙어 있는 채로 우주선 엔진 여섯 기를 켜고 갈라섭니다.'],
        flip: ['부스터 뒤집기', '우주선의 배기에 밀리며 몸을 돌립니다.'],
        boostback: ['되돌아가기 연소', '엔진 열세 기로 발사장 쪽으로 방향을 바꿉니다.'],
      },
      panel: {
        steps: [[0, '상승', '33기 연소'], [C.FLIGHT.STAGING.MECO, '부스터 엔진 정지', '가운데 3기만 남김'], [C.FLIGHT.STAGING.IGNITE, '핫스테이징', '우주선 6기 점화'], [C.FLIGHT.STAGING.SEP, '분리', '두 단이 벌어짐'], [C.FLIGHT.STAGING.BOOSTBACK, '되돌아가기 연소', '부스터 13기']],
        rows: [['고도', (p) => km(p.altitude)], ['부스터 속도', (p) => kms(p.speed)], ['부스터 방향 (수평 기준)', (p) => deg(p.angle)], ['부스터 엔진', (p) => p.lit + '기'], ['우주선 엔진', (p) => (p.ship.vac > 0.01 ? '6기' : '정지')],
          ['두 단 사이', (p) => { const d = Math.max(0, Math.hypot(p.ship.pos.x - p.pos.x, p.ship.pos.y - p.pos.y) - C.STACK_Y); return d < 1000 ? Math.round(d) + ' m' : km(d); }]],
        note: '핫스테이징(T+2:20)과 되돌아가기 연소(T+2:25)의 시각은 SpaceX가 공개한 값입니다. 고도, 속도, 도는 방향과 빠르기는 연출값입니다.',
      },
    }),
    booster: chapter('booster', boosterChoreo, BOOSTER_CAMERAS, BT, {
      sub: '3장 · 2번 타워의 부스터 포획, 움직임은 연출값', glyph: G_BOOSTER, card: ['이륙 6분 뒤', '부스터가 발사장으로 돌아옵니다. 이번에는 2번 타워입니다.'],
      captions: {
        glide: ['부스터 귀환', '엔진을 끈 채, 그리드 핀 세 장으로 자세를 잡으며 떨어집니다.'],
        brake: ['착륙 연소', '엔진 열세 기로 속도를 줄입니다. 곧 가운데 한 기가 꺼지고 열두 기로 계속합니다.'],
        approach: ['타워 접근', '다섯 기로 줄이고, 두 팔 사이로 옮겨 갑니다.'],
        touch: ['부스터 포획', '그리드 핀 아래의 받침이 2번 타워의 두 팔에 걸립니다.'],
        held: ['첫 번째 포획 완료', '이륙 6분 29초 뒤. 우주선은 아직 올라가는 중입니다.'],
      },
    }),
    entry: chapter('entry', entryChoreo, ENTRY_CAMERAS, C.FLIGHT.ENTRY, {
      space: true, sub: '4장 · 22시간을 네 장면으로 줄임, 움직임은 연출값', glyph: G_SHIP, card: ['그동안 우주선은', '궤도에 올라 위성을 내려놓고 하루 가까이 돕니다.'],
      captions: {
        insert: ['궤도 진입 연소', '엔진 한 기를 다시 켜서 궤도에 오릅니다.'],
        deploy: ['위성 배치', '스타링크 V3 스물네 기를 하나씩 내보냅니다.'],
        deorbit: ['궤도 이탈 연소', '꼬리를 앞으로 돌리고 10초쯤 속도를 줄입니다.'],
        entry: ['대기권 재진입', '배의 타일을 앞으로 하고 공기 속으로 들어갑니다.'],
        plasma: ['플라스마', '달아오른 공기가 기체를 감쌉니다.'],
      },
      panel: {
        steps: [[0, '궤도 진입 연소', '1기, 약 20초'], [C.FLIGHT.ENTRY.DEPLOY, '위성 배치', '24기, 약 40분'], [C.FLIGHT.ENTRY.DEORBIT, '궤도 이탈 연소', '1기, 약 10초'], [C.FLIGHT.ENTRY.ENTRY, '재진입', '받음각을 크게'], [26.5, '플라스마', '가장 뜨거운 구간']],
        rows: [['고도', (p) => km(p.altitude)], ['속도', (p) => kms(p.speed)], ['기수 방향 (수평 기준)', (p) => deg(p.angle)], ['엔진', (p) => p.lit + '기'], ['내보낸 위성', (p) => Math.round(clamp(p.t >= C.FLIGHT.ENTRY.DEORBIT ? 24 : p.deploy < 0 ? 0 : Math.ceil(p.deploy * 3), 0, 24)) + '기'],
          ['빨리 감기', (p) => '×' + Math.round((entryChoreo.clock(p.t + 0.001) - entryChoreo.clock(p.t)) * 1000)]],
        note: '네 사건의 시각은 SpaceX가 공개한 값이고 화면은 그 안에서 빨리 감습니다. 고도, 속도, 자세, 빛은 연출값이며, 위성과 배출구는 단순한 모양입니다.',
      },
    }),
    ship: chapter('ship', choreo, null, C.T, {
      sub: '5장 · 다중 노출 사진 한 장을 3D로 다시 세운 재현 영상', glyph: G_SHIP, card: ['이륙 22시간 31분 뒤', '발사했던 1번 타워로 우주선이 돌아옵니다.'],
      captions: null,
    }),
  };
  // the booster hangs on tower B while the ship comes home
  const HELD = boosterChoreo.sample(BT.END), ORDER = Object.keys(CH);
  const nextOf = (c, by) => CH[ORDER[clamp(ORDER.indexOf(c.id) + by, 0, ORDER.length - 1)]];
  let ch = CH.ship;

  // ── playback state ────────────────────────────────────────────────────────
  let t = END, prevT = END;
  let playing = false, speed = 1;
  let camName = 'auto', lastRig = 'photo';
  let ghostMode = 'off', frame23 = false, hudOff = false, infoOpen = false;
  let dirty = true, black = 1;                  // black: 1 = fully faded out
  let started = false;                          // has playback ever begun (the opening card is up until then)
  const plumeParams = { throttle: pose.throttle, startup: pose.startup, gimbal: 0, time: 0 };
const jet = { throttle: [0, 0, 0], startup: [0, 0, 0], gimbal: 0, time: 0 }, NO_FINS = [0, 0, 0];
  const centreParams = { throttle: null, startup: null, gimbal: 0, time: 0 };
  const CARD_CUT = 1.0, CARD_END = 3.4;         // the card between chapters: when the picture changes under it, and its length (s)
  let card = 0;                                 // seconds the card has been up; 0 = not showing
  const state = { t, prevT, dt: 0, playing, camera: cams.camera, pose, rig: lastRig };

  // ── layout ────────────────────────────────────────────────────────────────
  let W = 0, H = 0, resScale = 1;
  const rect = { x: 0, y: 0, w: 2, h: 2 };
  const DPR_CAP = ctx.quality.tier === 'low' ? 1.5 : 2;
  const MAX_PIXELS = ctx.quality.tier === 'low' ? 1.6e6 : 3.8e6;
  function layout() {
    stage.style.setProperty('--band-h', $('band').offsetHeight + 'px');
    const cw = Math.max(1, stage.clientWidth), ch = Math.max(1, stage.clientHeight);
    const s = Math.min(window.devicePixelRatio || 1, DPR_CAP, Math.sqrt(MAX_PIXELS / (cw * ch))) * resScale;
    const w = Math.max(2, Math.round(cw * s)), h = Math.max(2, Math.round(ch * s));
    if (w !== W || h !== H) { W = w; H = h; renderer.setSize(W, H, false); }
    if (frame23) {
      let pw = Math.round(H * 2 / 3), ph = H;
      if (pw > W) { pw = W; ph = Math.min(H, Math.round(W * 1.5)); }
      rect.w = pw; rect.h = ph; rect.x = Math.floor((W - pw) / 2); rect.y = Math.floor((H - ph) / 2);
    } else { rect.x = 0; rect.y = 0; rect.w = W; rect.h = H; }
    dirty = true;
  }

  // ── one frame ─────────────────────────────────────────────────────────────
  const guarded = {};
  const guard = (name, fn) => {
    if (guarded[name]) return;
    try { fn(); } catch (e) { guarded[name] = true; problems.push(name + ' (update)'); console.error('[cine] ' + name + ' update failed:', e); }
  };

  function render() {
    renderer.info.reset();
    const onShip = ch === CH.ship, p = ch.pose, camera = ch.cams.camera;
    lastRig = ch.cams.update(card > 0 && onShip ? 'photo' : camName, t, rect.w / rect.h);
    ch.choreo.sample(t, p);
    ctx.uTime.value = t;

    // where it is played: at the site under a clear sky, or above the air in plain sunlight
    const high = !!ch.space;
    lightFor(ch.id);
    sky.mesh.visible = ground.group.visible = site.group.visible = !high; space.world.visible = high;
    ctx.shared.uFogDensity.value = scene.fog.density = high ? 0 : ctx.fog.density;
    sun.intensity = Math.PI * (high ? 1.5 : SUN); sun.castShadow = !high; scene.environmentIntensity = high ? 0.22 : 1;
    ctx.shared.uShadowTexel.value.set(1 / sun.shadow.mapSize.x, !high && sun.shadow.map ? 1 : 0);
    if (sun.shadow.map) ctx.shared.uShadowMap.value = sun.shadow.map.texture; else dirty = true;

    const onBooster = ch === CH.booster, flying = !onShip && !onBooster, sp = flying ? p.ship : p;
    const bp = onShip ? HELD : p;                             // the booster stays on tower B once it is there
    ship.group.visible = flying || (onShip && card === 0);    // behind the card the pad stands empty
    booster.group.visible = ch !== CH.entry;
    ship.group.position.copy(sp.pos); ship.group.quaternion.copy(sp.quat);
    booster.group.position.copy(bp.pos); booster.group.quaternion.copy(bp.quat);

    guard('ship', () => {
      if (onShip) ship.setFlaps(p.flaps.fwd, p.flaps.aft); else ship.setFlaps(p.flapFwd || 0, p.flapAft || 0);
      ship.setGlow(sp.throttle);
    });
    plume.group.visible = onShip;
    if (onShip) { plumeParams.gimbal = p.gimbal; plumeParams.time = t; guard('plume', () => plume.set(plumeParams)); }
    guard('booster', () => { booster.setFins(bp.fins || NO_FINS); if (booster.group.visible) booster.setGlow(bp.throttle, bp.mid, bp.outer); });
    guard('booster plume', () => {
      if (onBooster) { const few = smoothstep(BT.DOWN, BT.DOWN + 0.5, t); for (let i = 0; i < 2; i++) look[i] = lerp(LOOK_MANY[i], LOOK_FEW[i], few); jet.look = centreParams.look = look; } else jet.look = LOOK_MANY;
      boosterPlumes.forEach((pl, k) => {
        pl.group.visible = onBooster;
        if (!onBooster) return;
        if (k) {
          for (let i = 0; i < 3; i++) { const m = 3 * (k - 1) + i, own = m < 10; jet.throttle[i] = own ? p.mid[m] : 0; jet.startup[i] = own ? p.midStartup[m] : 0; }
          jet.gimbal = p.gimbal; jet.time = t; pl.set(jet); return;
        }
        centreParams.throttle = p.throttle; centreParams.startup = p.startup; centreParams.gimbal = p.gimbal; centreParams.time = t; pl.set(centreParams);
      });
      const lift = ch === CH.launch, mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
      const burst = (j, on, level, dense) => { bundleSet.throttle[0] = on ? level : 0; bundleSet.gimbal = p.gimbal || 0; bundleSet.time = t; bundleSet.level = dense; j.set(bundleSet); };
      burst(thirteen, onBooster, onBooster ? Math.max(mean(p.throttle), mean(p.mid)) : 0, look[0]);
      burst(all33, lift, lift ? p.outer || p.mid[0] : 0, 1);
    });
    guard('space', () => {
      const st = ch === CH.staging, en = ch === CH.entry;
      const vac = (j, level) => j.set({ throttle: [level > 0.003 ? 1 : 0], level, time: t, gimbal: 0 });
      vac(vacBooster, st ? Math.max(0.42 * p.throttle[0], 0.55 * p.mid[0], p.outer) : 0);
      vac(vacShip, st ? 0.45 * p.ship.throttle[0] + 0.6 * p.ship.vac : 0);
      vac(vacOne, en ? 1.4 * p.throttle[0] : 0);
      plasma.set(en ? p.ship.plasma : 0, t);
      payload.set(en ? p.deploy : -1);
      if (high) { space.update(camera, p.altitude + camera.position.y, en ? t * 6 : t); fx.light.intensity = 0; }
    });
    guard('arms', () => site.setArms(onShip ? p.arms : 0, onBooster ? p.arms : onShip ? 1 : 0));

    // exposures: left on screen when asked, and stacked up over the closing shot of the edit
    const closing = camName === 'auto' && lastRig === 'photo';
    for (let k = 0; k < ghosts.length; k++) {
      const g = ghosts[k];
      g.group.visible = !onShip || card > 0 ? false : ghostMode === 'all' ? Math.abs(t - g.t) > 0.06 : ghostMode === 'past' ? t >= g.t + 0.03 : (closing && t >= 37.15 + k * 0.11);
    }

    state.t = t; state.prevT = prevT; state.dt = t - prevT; state.playing = playing; state.rig = lastRig; state.pose = p; state.camera = camera;
    guard('sky', () => sky.update(state));
    guard('ground', () => ground.update(state));
    guard('site', () => site.update(state));
    guard('fx', () => { for (const [own, f] of [[CH.ship, fx], [CH.booster, boosterFx], [CH.launch, launchFx]]) if (ch === own) f.update(state); else f.hide(); });

    if (rect.w !== W || rect.h !== H) {
      renderer.setRenderTarget(null);
      renderer.setViewport(0, 0, W, H); renderer.setScissorTest(false);
      renderer.setClearColor(0x000000, 1); renderer.clear(true, true, false);
    }
    viewOpts.x = rect.x; viewOpts.y = rect.y; viewOpts.w = rect.w; viewOpts.h = rect.h; viewOpts.fade = high ? Math.max(black, p.dip) : black;
    guard('post', () => {
      post.params.time = t;
      post.setSize(rect.w, rect.h);
      post.render(scene, camera, viewOpts);
    });
    if (guarded.post) fallbackPost.render(scene, camera, viewOpts);     // plain picture if the pipeline broke
  }
  const viewOpts = { x: 0, y: 0, w: 2, h: 2, fade: 0 };

  // ── text on screen ────────────────────────────────────────────────────────
  const CAPTIONS = {
    descent: ['벨리플롭', '배를 아래로 한 채, 네 장의 플랩으로 자세를 잡으며 떨어집니다.'],
    ignition: ['엔진 점화', '가운데 엔진 세 기가 차례로 켜집니다.'],
    flip: ['플립', '꼬리를 아래로 돌려 곧게 섭니다.'],
    landing: ['착륙 연소', '속도를 줄이면서 타워 쪽으로 옮겨 갑니다.'],
    catch: ['타워 포획', '닫히는 두 팔 위에 기체가 걸립니다.'],
    secured: ['포획 완료', '엔진이 꺼지고, 남은 가스를 내보냅니다.'],
  };
  CH.ship.captions = CAPTIONS;
  const camLabel = {}; cams.list.forEach((c) => { camLabel[c.id] = c.label; });
  const el = {
    sub: $('slateSub'), tEnd: $('tEnd'), attPath: $('attPath'), roEng: $('roEng'), lampBox: $('lamps'), card: $('card'), cardTitle: $('cardTitle'), cardLine: $('cardLine'), roAltU: $('roAltU'), roSpdU: $('roSpdU'), chapters: $('chapters'),
    roT: $('roT'), roAlt: $('roAlt'), roSpd: $('roSpd'), tNow: $('tNow'), camNow: $('camNow'),
    scrub: $('scrub'), caption: $('caption'), capTitle: $('capTitle'), capLine: $('capLine'),
    play: $('play'), playIcon: $('playIcon'), poster: $('poster'), speed: $('speed'),
    ghosts: $('ghosts'), frame: $('frame'), sound: $('sound'), soundWave: $('soundWave'),
    attG: $('attG'), lamps: Array.from($('lamps').children),
    full: $('full'), infoBtn: $('infoBtn'), info: $('info'), cams: $('cams'), marks: $('marks'), band: $('band'),
  };
  const fmt = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return String(m).padStart(2, '0') + ':' + r.toFixed(1).padStart(4, '0'); };
  let shownPhase = '', shownCam = '', scrubbing = false, hudClock = 0;
  function hud(force) {
    const now = performance.now();
    if (!force && now - hudClock < 80) return;
    hudClock = now;
    const pose = ch.pose, END = ch.end, CAPTIONS = ch.captions;
    el.roT.textContent = missionClock(ch.clock(t));
    const far = pose.altitude >= 1e4, fast = pose.speed >= 1000;
    el.roAlt.textContent = far ? (pose.altitude / 1000).toFixed(1) : String(Math.round(pose.altitude)); el.roAltU.textContent = far ? 'km' : 'm';
    el.roSpd.textContent = fast ? (pose.speed / 1000).toFixed(2) : String(Math.round(pose.speed)); el.roSpdU.textContent = fast ? 'km/s' : 'm/s';
    el.tNow.textContent = fmt(t);
    el.attG.setAttribute('transform', 'rotate(' + (90 - pose.angle / DEG).toFixed(1) + ' 17 17)');     // nose-up glyph, turned to the pose
    if (ch === CH.ship) for (let i = 0; i < 3; i++) el.lamps[i].classList.toggle('on', pose.throttle[i] > 0.005 || pose.startup[i] > 0);
    else el.roEng.textContent = pose.lit + '기';
    if (!scrubbing) el.scrub.value = String(t);
    el.scrub.style.setProperty('--p', (t / END * 100).toFixed(2) + '%');
    el.scrub.setAttribute('aria-valuetext', t.toFixed(1) + '초, ' + CAPTIONS[pose.phase][0]);
    if (pose.phase !== shownPhase) {
      shownPhase = pose.phase;
      el.capTitle.textContent = CAPTIONS[shownPhase][0];
      el.capLine.textContent = CAPTIONS[shownPhase][1];
    }
    const camText = camName === 'auto' ? '연출 컷 · ' + (camLabel[lastRig] || '') : (camLabel[camName] || '');
    if (camText !== shownCam) { shownCam = camText; el.camNow.textContent = camText; }
    paintFlow();
    if (teleOn) paintPanel();
  }

  // ── the solved air flow beside the two catches ────────────────────────────
  const flowCv = $('flow'), flowBtn = $('flowBtn'), flowG = flowCv.getContext('2d');
  const flow = safe('flow', () => createFlowPanel(CFD_FILM), { draw: () => false, ready: () => false, at: () => null, loaded: Promise.resolve() });
  let flowOn = true;
  function paintFlow() {
    const show = flowOn && started && card === 0 && flow.ready(ch.id, t);
    flowCv.hidden = !show; flowBtn.hidden = !CFD_FILM || !CFD_FILM[ch.id];
    if (!show) return;
    const r = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(flowCv.clientWidth * r), h = Math.round(flowCv.clientHeight * r);
    if (flowCv.width !== w || flowCv.height !== h) { flowCv.width = w; flowCv.height = h; }
    flowG.clearRect(0, 0, w, h);
    flow.draw(flowG, ch.id, ch.pose, 0, 0, w, h, { font: getComputedStyle(stage).fontFamily, small: flowCv.clientWidth < 200 });
  }
  flow.loaded.then(() => { dirty = true; }); gas.loaded.then(() => { dirty = true; });
  const setFlow = (v) => { flowOn = !!v; flowBtn.setAttribute('aria-pressed', String(flowOn)); paintFlow(); };
  flowBtn.addEventListener('click', () => { setFlow(!flowOn); wake(); });

  // ── every number, for every chapter ───────────────────────────────────────
  const telemetry = {};
  const dataOf = (id) => telemetry[id] || (telemetry[id] = createTelemetry(id, CH[id].choreo, CH[id].clock, CFD_FILM));
  const download = (name, text, type) => { const a = document.createElement('a'), u = URL.createObjectURL(new Blob([text], { type })); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); };
  const allData = () => JSON.stringify({ note: '연출 시뮬레이터의 값이며 실제 비행 기록이 아닙니다.', fps: 30, mass: MASS, columns: Object.fromEntries(ORDER.map((id) => [id, dataOf(id).columns])),
    rows: Object.fromEntries(ORDER.map((id) => [id, dataOf(id).rows(30).map((r) => dataOf(id).columns.map((c) => (typeof r[c.key] === 'number' ? Number(r[c.key].toPrecision(7)) : r[c.key])))])),
    gas: GAS_FILM && GAS_FILM.csv,
    cfd: CFD_FILM && Object.fromEntries(Object.entries(CFD_FILM).map(([id, s]) => [id, s.states])) });
  for (const [label, name, make, type] of [['모든 장 (JSON)', 'starship-flight16-all.json', allData, 'application/json'],
    ...[['launch', '발사'], ['staging', '단 분리'], ['booster', '1단 포획'], ['entry', '궤도·재진입'], ['ship', '2단 포획']].map(([id, n]) => [n + ' (CSV)', 'starship-flight16-' + id + '.csv', () => '\ufeff' + dataOf(id).csv(30), 'text/csv']),
    ...Object.entries(GAS_FILM ? GAS_FILM.csv : {}).map(([k, text]) => [{ jets: '불꽃·오일러', smoke_launch: '발사 연기·LBM', smoke_booster: '1단 연기·LBM', smoke_ship: '2단 연기·LBM' }[k] + ' (CSV)', 'starship-flight16-gas-' + k + '.csv', () => '\ufeff' + text, 'text/csv'])]) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'text-btn'; b.textContent = label;
    b.addEventListener('click', () => download(name, make(), type)); $('downloads').appendChild(b);
  }

  // ── instrument panel ──────────────────────────────────────────────────────
  // Everything shown here is read straight from the choreography's keyframe
  // tracks (05_choreo.js): it reports the animation, nothing is computed from
  // a vehicle model.
  let teleOn = false, teleDrawn = false;
  const TN = 800;
  const track = () => new Float32Array(TN + 1);
  const tele = { alt: track(), sink: track(), ang: track(), rate: track(), ff: track(), fa: track(), gim: track(), gimB: track(), eng: [track(), track(), track()] };

  // Each centre nozzle's two swivel angles, as the animation poses them:
  //   a — about the ship's Z axis: the common deflection that swings the tail round in the flip plane
  //   b — about the ship's X axis: a small sideways trim, opposite on each engine, that follows the animated roll
  // Keyframe values again; no vehicle model is solved to get them.
  const anchorAz = ship.engineAnchors.map((v) => Math.atan2(v.x, v.z));
  const nz = [{ a: 0, b: 0 }, { a: 0, b: 0 }, { a: 0, b: 0 }];
  function nozzleAngles(p) {
    for (let i = 0; i < 3; i++) {
      const on = p.throttle[i] > 0.005 || p.startup[i] > 0 ? 1 : 0;
      const trim = -0.6 * p.roll * on;
      nz[i].a = p.gimbal * on + trim * Math.cos(anchorAz[i]);
      nz[i].b = trim * Math.sin(anchorAz[i]);
    }
    return nz;
  }
  // Tower-side geometry of the scene, read from the same constants the 3D models are built from.
  const ARM_HINGE_X = 7.0, ARM_HALF_W = 0.8;                 // hinge line and half width of an arm (30_site.js)
  const ARM_HINGE_Z = C.ARM.closedInnerZ + ARM_HALF_W;
  const AFT_TOP_Y = C.SHIP.flapAftTopY, AFT_SPAN = C.SHIP.flapSpan;   // top edge and outboard reach of a rear flap
  const PIN_TIP_Z = 5.8;                                     // how far the lift pins reach from the long axis
  const armOpenDeg = (p) => C.ARM.openDeg * (1 - p.arms);
  const pinGap = (p) => p.pos.y + C.SHIP.catchPinY * Math.sin(p.angle) - C.ARM_TOP_Y;      // pin underside above the rail top
  const aftGap = (p) => p.pos.y + AFT_TOP_Y * Math.sin(p.angle) - C.ARM_TOP_Y;             // rear-flap top edge above the rail top
  const railInnerZ = (deg, x) => ARM_HINGE_Z + (x - ARM_HINGE_X) * Math.tan(deg * DEG) - ARM_HALF_W / Math.cos(deg * DEG);
  tele.arm = track(); tele.pin = track(); tele.armN = track(); tele.pinN = track(); tele.vx = track(); tele.x = track(); tele.y = track(); tele.roll = track();
  const telePhase = [];
  {
    const p = choreo.newPose();
    for (let i = 0; i <= TN; i++) {
      choreo.sample(i / TN * END, p);
      nozzleAngles(p);
      tele.alt[i] = p.altitude; tele.sink[i] = -p.vel.y; tele.vx[i] = p.vel.x;
      tele.x[i] = p.pos.x; tele.y[i] = p.pos.y; tele.roll[i] = p.roll / DEG;
      tele.ang[i] = p.angle / DEG; tele.rate[i] = p.angRate / DEG;
      tele.ff[i] = p.flaps.fwd / DEG; tele.fa[i] = p.flaps.aft / DEG;
      tele.gim[i] = nz[0].a / DEG; tele.gimB[i] = nz[0].b / DEG;
      for (let e = 0; e < 3; e++) tele.eng[e][i] = p.throttle[e];
      tele.arm[i] = armOpenDeg(p); tele.pin[i] = pinGap(p);
      tele.armN[i] = tele.arm[i] / C.ARM.openDeg; tele.pinN[i] = clamp(tele.pin[i] / 60, 0, 1);
      telePhase.push(p.phase);
    }
  }

  // ── control sequence: three lanes of steps, each with the time the animation enters it ──
  // The times are found by scanning the keyframe tracks; `why` says what the step is keyed to.
  const SEQ = (() => {
    const T = C.T, p = choreo.newPose();
    const m = { lean: null, raise: null, upright: null, armStart: null, armClosed: null };
    for (let x = T.FLIP; x <= T.CATCH; x += 0.01) {
      choreo.sample(x, p);
      const a = p.angle / DEG, w = p.angRate / DEG;
      if (m.lean === null) { if (a > 90 && w < 3) m.lean = x; }
      else if (m.raise === null) { if (w < -3) m.raise = x; }
      else if (m.upright === null && Math.abs(a - 90) < 1.5 && Math.abs(w) < 3) m.upright = x;
      if (m.armStart === null && p.arms > 0.02) m.armStart = x;
      if (m.armClosed === null && p.arms > 0.98) m.armClosed = x;
    }
    const or = (v, d) => (v === null ? d : v);
    const ignAlt = Math.round(choreo.sample(T.IGNITE, p).altitude);
    const on = choreo.engineOn, off = choreo.engineOff;
    return {
      marks: m,
      ship: [
        { t: 0, name: '벨리플롭', why: '플랩 네 장으로 수평 자세를 잡고 낙하' },
        { t: T.FLIP, name: '플립', why: '가운데 엔진 세 기 연소 · 짐벌로 꼬리를 아래로' },
        { t: or(m.lean, E[10]), name: '뒤로 기울여 감속', why: '수직을 지나 젖힘 · 수평 속도를 줄임' },
        { t: or(m.raise, E[11]), name: '세우기', why: '포획점 위로 다가섬 · 자세각을 90° 로' },
        { t: or(m.upright, E[13]), name: '수직 하강', why: '자세각 90° ± 1.5° · 두 팔 사이로 내려감' },
        { t: T.CATCH, name: '접촉 · 매달림', why: '핀이 레일에 닿음' },
      ],
      thrust: [
        { t: 0, name: '점화 전', why: '엔진 꺼짐' },
        { t: on[1], name: '엔진 2 · 3 점화', why: '고도 ' + ignAlt + ' m · ' + T.ENGINE_STAGGER + '초 간격' },
        { t: on[0], name: '엔진 1 점화 · 3기 연소', why: '한 쌍 다음에 혼자 있는 엔진' },
        { t: off[0], name: '엔진 1 정지 · 2기 연소', why: '첫 점화 ' + T.SINGLE_OFF + '초 뒤 (중계 표시등)' },
        { t: off[1], name: '엔진 2 정지 · 1기 연소', why: '첫 점화 ' + T.PAIR_OFF + '초 뒤 · 마지막 하강은 한 기로' },
        { t: off[2], name: '모두 정지', why: '팔에 실린 뒤' },
      ],
      tower: [
        { t: 0, name: '개방 대기', why: '두 팔을 ' + C.ARM.openDeg + '° 벌린 채' },
        { t: or(m.armStart, T.CATCH - 2.5), name: '닫기', why: '접은 뒤 플랩 윗단이 레일 아래로 내려감' },
        { t: or(m.armClosed, T.CATCH - 1.2), name: '닫힘 · 접촉 대기', why: '레일이 핀 아래로 들어옴' },
        { t: T.CATCH, name: '하중 지지', why: '핀이 레일에 닿음' },
      ],
    };
  })();
  const tl = {
    panel: $('tele'), btn: $('teleBtn'),
    flapState: $('flapState'), flapF: $('flapF'), flapA: $('flapA'), flapFm: $('flapFm'), flapAm: $('flapAm'),
    engState: $('engState'), eng: [$('eng0'), $('eng1'), $('eng2')], gim: $('gim'), thrAll: $('thrAll'),
    fltState: $('fltState'), fAlt: $('fAlt'), fSink: $('fSink'), fAng: $('fAng'), fRate: $('fRate'), fPos: $('fPos'), fRot: $('fRot'),
    seqState: $('seqState'), twState: $('twState'), twAng: $('twAng'), twGap: $('twGap'), twPin: $('twPin'), twAft: $('twAft'),
    fHV: $('fHV'), hvBox: $('hvBox'), csv: $('csvBtn'),
  };

  // sequence lists: one button per step; pressing it goes to the moment the step begins
  const seqLanes = [['ship', 'seqShip'], ['thrust', 'seqThrust'], ['tower', 'seqTower']].map(([key, id]) => {
    const list = $(id), steps = SEQ[key];
    const items = steps.map((s) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button';
      const tm = document.createElement('time'); tm.textContent = s.t.toFixed(1) + 's';
      const nm = document.createElement('b'); nm.textContent = s.name;
      const why = document.createElement('small'); why.textContent = s.why;
      b.append(tm, nm, why);
      b.addEventListener('click', () => {
        openStage(); seek(s.t + 0.02); hud(true); wake();
      });
      li.appendChild(b); list.appendChild(li);
      return li;
    });
    return { steps, items, now: -1 };
  });
  function paintSeq() {
    const names = [];
    seqLanes.forEach((lane) => {
      let k = 0;
      for (let i = 0; i < lane.steps.length; i++) if (t >= lane.steps[i].t) k = i;
      names.push(lane.steps[k].name);
      if (k === lane.now) return;
      lane.now = k;
      lane.items.forEach((li, i) => { li.classList.toggle('is-now', i === k); li.classList.toggle('is-done', i < k); });
    });
    put(tl.seqState, names[0]);
  }
  $('teleJump').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-go]');
    if (!b) return;
    const sec = $(b.dataset.go);
    tl.panel.scrollTo({ top: sec.offsetTop - $('teleJump').offsetHeight - 6, behavior: 'smooth' });
  });

  // ── catch-tower plan: the two arms and the vehicle seen from straight above ──
  const planView = (() => {
    const cv = $('planCv');
    const X0 = -9, X1 = 67, ZH = 16.5;                     // metres shown: along the arms, and half the width across them
    let key = '';
    function draw(p) {
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return;
      const deg = armOpenDeg(p), above = pinGap(p), aft = aftGap(p);
      const k = [w, h, deg.toFixed(2), p.pos.x.toFixed(1), (p.angle / DEG).toFixed(1), (p.flaps.aft / DEG).toFixed(0), above > 60 ? 'far' : above.toFixed(0), aft > 0].join('|');
      if (k === key) return;
      key = k;
      const d = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.round(w * d); cv.height = Math.round(h * d);
      const g = cv.getContext('2d');
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, h);
      const sc = Math.min(w / (X1 - X0), h / (2 * ZH));
      const px = (x) => (w - (X1 - X0) * sc) / 2 + (x - X0) * sc, pz = (z) => h / 2 - z * sc;
      const steel = cssVar('--steel'), muted = cssVar('--muted'), flame = cssVar('--flame'), cool = cssVar('--cool'), line = cssVar('--line');
      g.font = '10px ' + cssVar('--font-sans'); g.textBaseline = 'middle';

      // tower
      const tw = C.TOWER_A.width / 2;
      g.fillStyle = 'rgba(197, 204, 210, 0.16)'; g.strokeStyle = muted; g.lineWidth = 1;
      g.fillRect(px(-tw), pz(tw), 2 * tw * sc, 2 * tw * sc); g.strokeRect(px(-tw) + 0.5, pz(tw) + 0.5, 2 * tw * sc - 1, 2 * tw * sc - 1);
      g.fillStyle = muted; g.textAlign = 'center'; g.fillText('탑', px(0), pz(0));
      // centre line and catch point
      g.strokeStyle = line; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(px(tw), pz(0)); g.lineTo(px(X1), pz(0)); g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.moveTo(px(C.CATCH.x), pz(-1.2)); g.lineTo(px(C.CATCH.x), pz(1.2)); g.stroke();

      // arms: a bar from each hinge, swung outward by the opening angle; the inner edge is the landing rail
      const a = deg * DEG, ca = Math.cos(a), sa = Math.sin(a), L = C.ARM.length;
      for (const side of [1, -1]) {
        const P = (along, off) => [px(ARM_HINGE_X + along * ca - off * sa), pz(side * (ARM_HINGE_Z + along * sa + off * ca))];
        g.fillStyle = 'rgba(197, 204, 210, 0.28)'; g.strokeStyle = steel; g.lineWidth = 1;
        g.beginPath();
        [P(0, -ARM_HALF_W), P(L, -ARM_HALF_W), P(L, ARM_HALF_W), P(0, ARM_HALF_W)].forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])));
        g.closePath(); g.fill(); g.stroke();
        g.strokeStyle = cssVar('--text'); g.lineWidth = 1.5;
        g.beginPath(); let q = P(2, -ARM_HALF_W); g.moveTo(q[0], q[1]); q = P(L, -ARM_HALF_W); g.lineTo(q[0], q[1]); g.stroke();
      }

      // vehicle: the hull as it projects onto the ground (a circle once it stands upright)
      const sx = p.pos.x, c = Math.cos(p.angle);
      if (sx < X0 + 5) {
        g.fillStyle = muted; g.textAlign = 'left';
        g.fillText('← 기체 ' + Math.round(C.CATCH.x - sx) + ' m 바깥', px(X0) + 4, pz(ZH) + 10);
      } else {
        const far = above > 60;
        g.globalAlpha = far ? 0.45 : 1;
        const R = C.SHIP.radius, half = Math.max(0, 0.5 * C.SHIP.length * Math.abs(c) - R);      // straight part of the projected hull
        g.fillStyle = 'rgba(232, 237, 241, 0.2)'; g.strokeStyle = steel; g.lineWidth = 1;
        g.beginPath();
        g.arc(px(sx + half), pz(0), R * sc, -Math.PI / 2, Math.PI / 2);
        g.arc(px(sx - half), pz(0), R * sc, Math.PI / 2, 1.5 * Math.PI);
        g.closePath(); g.fill(); g.stroke();
        // folded rear flaps: the widest thing that has to pass between the rails
        const hw = C.SHIP.radius + AFT_SPAN * Math.cos(p.flaps.aft), ax = sx + (AFT_TOP_Y - 6.5) * c;
        g.strokeStyle = cool; g.lineWidth = 2; g.globalAlpha *= aft > 0 ? 1 : 0.4;
        g.beginPath(); g.moveTo(px(ax), pz(-hw)); g.lineTo(px(ax), pz(hw)); g.stroke();
        g.globalAlpha = far ? 0.45 : 1;
        // lift pins
        const pxn = sx + C.SHIP.catchPinY * c;
        g.fillStyle = flame;
        for (const side of [1, -1]) g.fillRect(px(pxn) - 2, pz(side > 0 ? PIN_TIP_Z : -C.SHIP.radius + 0.2), 4, (PIN_TIP_Z - C.SHIP.radius + 0.2) * sc);
        g.globalAlpha = 1;
        if (far) { g.fillStyle = muted; g.textAlign = 'left'; g.fillText('레일 위 ' + Math.round(above) + ' m', px(X0) + 4, pz(ZH) + 10); }
      }
    }
    return { draw, reset() { key = ''; } };
  })();

  // ── height against sink rate, drawn once; the dot is moved by CSS ──
  const HV = { vMax: 80, hMax: 1600 };
  function drawHV() {
    const cv = $('chHV'), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return false;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * d); cv.height = Math.round(h * d);
    const g = cv.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const X = (v) => clamp(v / HV.vMax, 0, 1) * w, Y = (a) => h - clamp(a / HV.hMax, 0, 1) * h;
    g.strokeStyle = cssVar('--line'); g.lineWidth = 1;
    for (const v of [20, 40, 60]) { const x = Math.round(X(v)) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (const a of [500, 1000, 1500]) { const y = Math.round(Y(a)) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    // reference: constant deceleration from the ignition point down to rest at the catch height
    const iIgn = Math.round(C.T.IGNITE / END * TN), iCatch = Math.round(C.T.CATCH / END * TN);
    const h0 = tele.alt[iIgn], v0 = tele.sink[iIgn], hc = tele.alt[iCatch];
    g.strokeStyle = cssVar('--cool'); g.lineWidth = 1.2; g.setLineDash([4, 3]);
    g.beginPath();
    for (let i = 0; i <= 60; i++) { const a = hc + (h0 - hc) * i / 60, v = v0 * Math.sqrt(i / 60); if (i) g.lineTo(X(v), Y(a)); else g.moveTo(X(v), Y(a)); }
    g.stroke(); g.setLineDash([]);
    g.strokeStyle = cssVar('--steel'); g.lineWidth = 1.5; g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i <= iCatch; i++) { const x = X(tele.sink[i]), y = Y(tele.alt[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
    g.font = '10px ' + cssVar('--font-sans'); g.fillStyle = cssVar('--muted'); g.textBaseline = 'middle';
    const tag = (i, text, dx, align) => {
      const x = X(tele.sink[i]), y = Y(tele.alt[i]);
      g.fillStyle = cssVar('--flame'); g.beginPath(); g.arc(x, y, 2.5, 0, 6.2832); g.fill();
      g.fillStyle = cssVar('--muted'); g.textAlign = align; g.fillText(text, x + dx, y);
    };
    tag(iIgn, '점화', -6, 'right');
    tag(Math.round(choreo.engineOff[0] / END * TN), '엔진 1 정지', 7, 'left');
    tag(iCatch, '접촉', 7, 'left');
    return true;
  }

  // ── figures that do not change with time: the catch check, the spec comparison, the reference sums ──
  {
    const p = choreo.sample(C.T.CATCH - 0.05);
    const rows = [
      ['연직 속도', Math.abs(p.vel.y), 1, 'm/s', 3],
      ['수평 속도', Math.abs(p.vel.x), 1, 'm/s', 1.5],
      ['포획점에서 벗어난 거리', Math.abs(p.pos.x - C.CATCH.x), 1, 'm', 3],
      ['기울기', Math.abs(p.angle / DEG - 90), 1, '°', 5],
      ['각속도', Math.abs(p.angRate / DEG), 1, '°/s', 5],
    ];
    const ul = $('checks');
    rows.forEach(([label, v, digits, unit, tol]) => {
      const li = document.createElement('li'), mark = document.createElement('i'), name = document.createElement('span'), val = document.createElement('b'), lim = document.createElement('small');
      const ok = v <= tol;
      mark.textContent = ok ? '✓' : '✗'; if (!ok) mark.className = 'no';
      name.textContent = label;
      val.textContent = v.toFixed(digits) + (unit.charAt(0) === '°' ? '' : ' ') + unit; lim.textContent = '≤ ' + tol;
      val.appendChild(lim); li.append(mark, name, val); ul.appendChild(li);
    });

    let maxGim = 0, maxAft = 0, thrMax = 0;
    for (let i = 0; i <= TN; i++) { maxGim = Math.max(maxGim, Math.abs(tele.gim[i])); maxAft = Math.max(maxAft, tele.fa[i]); thrMax = Math.max(thrMax, tele.eng[1][i]); }
    const spec = $('spec');
    [
      ['우주선 길이', '52.1 m', C.SHIP.length + ' m'],
      ['지름', '9 m', 2 * C.SHIP.radius + ' m'],
      ['날개폭 (플랩 포함)', '17 m', 2 * (C.SHIP.radius + AFT_SPAN) + ' m'],
      ['엔진 (해면형 + 진공형)', '3 + 3', '3 + 3'],
      ['짐벌 범위', '15°', '최대 ' + maxGim.toFixed(0) + '°'],
      ['스로틀 범위', '40–100 %', '40–' + Math.round(thrMax * 100) + ' %'],
      ['발사탑 높이', '146 m', C.TOWER_A.height + ' m'],
      ['팔 레일 높이 *', '132 m', C.ARM_TOP_Y.toFixed(1) + ' m'],
      ['팔 길이 *', '36 m', C.ARM.length + ' m'],
      ['팔 완전 개방각 *', '35°', C.ARM.openDeg + '°'],
      ['핀 높이 (바닥 기준) *', '38 m', (C.SHIP.length / 2 + C.SHIP.catchPinY).toFixed(0) + ' m'],
      ['닫힌 레일–동체 간격 *', '0.5 m', (C.ARM.closedInnerZ - C.SHIP.radius).toFixed(1) + ' m'],
      ['뒤 플랩 접힘각 *', '80°', maxAft.toFixed(0) + '°'],
    ].forEach(([k, ref, here]) => {
      const dt = document.createElement('dt'), a = document.createElement('dd'), b = document.createElement('dd');
      dt.textContent = k; a.textContent = ref; b.textContent = here;
      spec.append(dt, a, b);
    });
    $('twOpenMax').textContent = String(C.ARM.openDeg);

    // The three closed-form sums from the public reel, with its own numbers, next to what this animation does.
    const M = 120e3, G0 = 9.81, RHO = 1.2, CD = 1.0, AREA = 468;
    const vt = Math.sqrt(2 * M * G0 / (RHO * CD * AREA)), acc = 2 * G0 - G0;
    const iIgn = Math.round(C.T.IGNITE / END * TN), iCatch = Math.round(C.T.CATCH / END * TN);
    const sceneA = tele.sink[iIgn] * tele.sink[iIgn] / (2 * (tele.alt[iIgn] - tele.alt[iCatch]));
    $('refVt').textContent = vt.toFixed(1) + ' m/s';
    $('refVtS').textContent = tele.sink[Math.round(5 / END * TN)].toFixed(1) + ' m/s';
    $('refH').textContent = Math.round(vt * vt / (2 * acc)) + ' m · ' + (vt / acc).toFixed(1) + ' s';
    $('refHS').textContent = Math.round(tele.alt[iIgn]) + ' → ' + Math.round(tele.alt[iCatch]) + ' m · ' + (C.T.CATCH - C.T.IGNITE).toFixed(1) + ' s';
    $('refA').textContent = sceneA.toFixed(1) + ' m/s² (' + (sceneA / G0).toFixed(2) + ' g)';
    $('refPin').textContent = Math.round(M * G0 / 2 / 1000) + ' kN';
  }

  // ── the whole time history as CSV text, for pasting into a spreadsheet ──
  function historyCsv() {
    const head = ['t_s', 'phase', 'x_m', 'y_m', 'altitude_m', 'vx_mps', 'sink_mps', 'attitude_deg', 'att_rate_dps', 'roll_deg',
      'flap_fwd_deg', 'flap_aft_deg', 'eng1_level', 'eng2_level', 'eng3_level', 'gimbal_pitch_deg', 'gimbal_side_deg', 'arm_open_deg', 'pin_above_rail_m'];
    const out = ['# 연출 애니메이션의 키프레임 값입니다. 실제 비행·제어 기록이 아닙니다.', head.join(',')];
    for (let i = 0; i <= TN; i++) {
      out.push([(i / TN * END).toFixed(2), telePhase[i], tele.x[i].toFixed(1), tele.y[i].toFixed(1), tele.alt[i].toFixed(1), tele.vx[i].toFixed(2), tele.sink[i].toFixed(2),
        tele.ang[i].toFixed(2), tele.rate[i].toFixed(2), tele.roll[i].toFixed(2), tele.ff[i].toFixed(1), tele.fa[i].toFixed(1),
        tele.eng[0][i].toFixed(3), tele.eng[1][i].toFixed(3), tele.eng[2][i].toFixed(3), tele.gim[i].toFixed(2), tele.gimB[i].toFixed(2),
        tele.arm[i].toFixed(1), tele.pin[i].toFixed(1)].join(','));
    }
    return out.join('\n');
  }
  let csvTimer = 0;
  tl.csv.addEventListener('click', async () => {
    const text = historyCsv();
    let how = '';
    try { await navigator.clipboard.writeText(text); how = '복사했습니다'; } catch (_) {
      // no clipboard permission here: put the text in a box, try the old copy command, else leave it selected to copy by hand
      const box = $('csvOut');
      box.value = text; box.hidden = false; box.focus({ preventScroll: true }); box.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      if (ok) box.hidden = true;
      how = ok ? '복사했습니다' : '아래 칸에서 직접 복사하세요';
    }
    tl.csv.textContent = how + ' · ' + (TN + 1) + '행';
    clearTimeout(csvTimer);
    csvTimer = setTimeout(() => { tl.csv.textContent = '시간 이력 복사 (CSV)'; }, 2600);
  });

  // ── nozzle inset: the engine bay on its own, seen from the tail ──
  // A second, tiny renderer. Its frame is fixed to the vehicle (origin on the
  // long axis at the engine-bay floor, +X toward the tiled belly).
  const nozView = (() => {
    const cv = $('nozView');
    let r3;
    try { r3 = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true }); } catch (e) { return null; }
    r3.setPixelRatio(1); r3.setClearColor(0x000000, 0);
    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xe6edf3, 0x2a2e33, 2.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, -7, 6); sc.add(key);
    const cam = new THREE.PerspectiveCamera(32, 1.4, 0.5, 300);
    const steel = new THREE.MeshStandardMaterial({ color: 0xb9c0c7, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide });
    const tile = new THREE.MeshStandardMaterial({ color: 0x1b1d20, metalness: 0.0, roughness: 0.7, side: THREE.DoubleSide });
    const dark = new THREE.MeshStandardMaterial({ color: 0x33373c, metalness: 0.5, roughness: 0.55, side: THREE.DoubleSide });
    const bell = new THREE.MeshStandardMaterial({ color: 0x565b61, metalness: 0.7, roughness: 0.4, side: THREE.DoubleSide });
    // skirt: tiled half toward +X, steel half toward -X; bay floor recessed a little
    const half = (start, mat) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 2.6, 40, 1, true, start, Math.PI), mat); m.position.y = 1.3; return m; };
    sc.add(half(0, tile), half(Math.PI, steel));
    const floor = new THREE.Mesh(new THREE.CircleGeometry(4.46, 48), dark); floor.rotation.x = Math.PI / 2; floor.position.y = 0.7; sc.add(floor);
    const lathe = (pts) => new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p[0], p[1])), 28);
    const outerGeo = lathe([[0.42, 0.7], [0.78, -0.2], [1.04, -1.1], [1.2, -1.9]]);
    for (let i = 0; i < 3; i++) {
      const a = (i * 120) * DEG, m = new THREE.Mesh(outerGeo, dark);        // same clocking as the vehicle model
      m.position.set(2.9 * Math.cos(a), 0, 2.9 * Math.sin(a)); sc.add(m);
    }
    const innerGeo = lathe([[0.2, 0], [0.38, -0.6], [0.54, -1.2], [0.65, -1.7]]);
    const flameGeo = new THREE.CylinderGeometry(0.6, 0.06, 1, 20, 1, true); flameGeo.translate(0, -0.5, 0);
    const coreGeo = new THREE.CylinderGeometry(0.3, 0.03, 1, 12, 1, true); coreGeo.translate(0, -0.5, 0);
    const label = (text) => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d'); g.font = '600 44px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#e8edf1'; g.fillText(text, 32, 35);
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
      s.scale.set(0.95, 0.95, 1); s.renderOrder = 5; return s;
    };
    const engines = ship.engineAnchors.map((v, i) => {
      const pivot = new THREE.Group();
      pivot.position.set(v.x, 0.5, v.z);                               // swivel point at the top of the bell
      pivot.add(new THREE.Mesh(innerGeo, bell));
      const glow = new THREE.Mesh(new THREE.CircleGeometry(0.5, 20), new THREE.MeshBasicMaterial({ color: 0xffc9a0, transparent: true, opacity: 0, side: THREE.DoubleSide }));
      glow.rotation.x = Math.PI / 2; glow.position.y = -1.0; pivot.add(glow);
      const flame = new THREE.Mesh(flameGeo, new THREE.MeshBasicMaterial({ color: 0xff8e68, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const core = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({ color: 0xfff1e6, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      flame.position.y = core.position.y = -1.7;
      pivot.add(flame, core);
      const tag = label(String(i + 1));
      const r = Math.hypot(v.x, v.z) || 1;
      tag.position.set(v.x * (1 + 1.35 / r), 0.4, v.z * (1 + 1.35 / r));
      sc.add(pivot, tag);
      return { pivot, glow, flame, core };
    });
    // orientation aids: the two aft-flap roots, the line joining them, and which side is which
    const flapMat = new THREE.MeshStandardMaterial({ color: 0x6f767d, metalness: 0.4, roughness: 0.55, side: THREE.DoubleSide });
    const stubGeoP = new THREE.BoxGeometry(0.32, 2.6, 2.6); stubGeoP.translate(0, 0, 1.3);
    const stubGeoN = new THREE.BoxGeometry(0.32, 2.6, 2.6); stubGeoN.translate(0, 0, -1.3);
    const stubP = new THREE.Mesh(stubGeoP, flapMat); stubP.position.set(0, 1.3, 4.45);
    const stubN = new THREE.Mesh(stubGeoN, flapMat); stubN.position.set(0, 1.3, -4.45);
    const joinLine = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.03, 8.9), new THREE.MeshBasicMaterial({ color: 0xff9b72 }));
    joinLine.position.y = 0.66;
    sc.add(stubP, stubN, joinLine);
    const caption = (text, x, z) => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 72;
      const g = c.getContext('2d'); g.font = '600 38px "IBM Plex Sans KR", "Malgun Gothic", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#e8edf1'; g.fillText(text, 160, 38);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
      sp.scale.set(7.2, 1.62, 1); sp.position.set(x, 1.3, z); sp.renderOrder = 6; sc.add(sp);
    };
    caption('상 · 등(스틸)', -6.1, 0);
    caption('하 · 배(타일)', 6.1, 0);
    caption('플랩', 0, 8.3);
    caption('플랩', 0, -8.3);
    const view = { yaw: -Math.PI / 2, pitch: -1.0, w: 0, h: 0 };
    let last = null;
    cv.addEventListener('pointerdown', (e) => { try { cv.setPointerCapture(e.pointerId); } catch (_) {} last = { x: e.clientX, y: e.clientY }; });
    cv.addEventListener('pointermove', (e) => {
      if (!last) return;
      view.yaw -= (e.clientX - last.x) * 0.01;
      view.pitch = clamp(view.pitch - (e.clientY - last.y) * 0.008, -1.45, 0.5);
      last.x = e.clientX; last.y = e.clientY;
      draw();
    });
    const up = () => { last = null; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    function draw() {
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return;
      const d = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(w * d), ph = Math.round(h * d);
      if (pw !== view.w || ph !== view.h) { view.w = pw; view.h = ph; r3.setSize(pw, ph, false); cam.aspect = pw / ph; cam.updateProjectionMatrix(); }
      const R = 27.5, cp = Math.cos(view.pitch);
      cam.position.set(R * cp * Math.sin(view.yaw), -0.6 + R * Math.sin(view.pitch), R * cp * Math.cos(view.yaw));
      cam.lookAt(0, -0.6, 0);
      r3.render(sc, cam);
    }
    return {
      set(angles, throttle, aftFold) {
        stubP.rotation.y = -aftFold; stubN.rotation.y = aftFold;           // the roots fold toward the back, as on the model
        for (let i = 0; i < engines.length; i++) {
          const e = engines[i], th = throttle[i];
          e.pivot.rotation.set(angles[i].b, 0, angles[i].a);
          const lit = th > 0.005;
          e.flame.visible = e.core.visible = lit;
          e.flame.scale.y = 1.2 + 7 * th; e.core.scale.y = 0.8 + 4 * th;
          e.flame.material.opacity = 0.35 + 0.5 * th; e.core.material.opacity = 0.5 + 0.5 * th;
          e.glow.material.opacity = lit ? 0.4 + 0.6 * th : 0;
        }
      },
      draw,
    };
  })();
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#ccc';

  function drawChart(id, lines, lo, hi, bars) {
    const cv = $(id), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return false;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * d); cv.height = Math.round(h * d);
    const g = cv.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const yOf = (v) => h - 3 - (clamp(v, lo, hi) - lo) / (hi - lo) * (h - 6);
    g.lineWidth = 1; g.strokeStyle = cssVar('--line');
    choreo.phases.forEach((ph) => {                 // faint tick where each stage begins
      if (ph.t <= 0) return;
      const x = Math.round(ph.t / END * w) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    });
    if (lo < 0 && hi > 0) { g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, yOf(0)); g.lineTo(w, yOf(0)); g.stroke(); g.setLineDash([]); }
    if (bars) {
      bars.forEach((b, row) => {
        g.fillStyle = b.color;
        for (let x = 0; x < w; x++) {
          const v = b.data[Math.round(x / (w - 1) * TN)];
          if (v > 0.005) { g.globalAlpha = 0.35 + 0.65 * v; g.fillRect(x, 3 + row * 5, 1, 3); }
        }
      });
      g.globalAlpha = 1;
    }
    lines.forEach((L) => {
      g.strokeStyle = L.color; g.lineWidth = 1.5; g.lineJoin = 'round';
      g.beginPath();
      for (let i = 0; i <= TN; i += 2) { const x = i / TN * w, y = yOf(L.data[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    });
    return true;
  }
  function drawTele() {
    const flame = cssVar('--flame'), cool = cssVar('--cool'), steel = cssVar('--steel');
    const ok = drawChart('chFlap', [{ data: tele.ff, color: flame }, { data: tele.fa, color: cool }], 0, 85);
    drawChart('chThr', [{ data: tele.eng[2], color: steel }, { data: tele.eng[1], color: cool }, { data: tele.eng[0], color: flame }], 0, 1);
    drawChart('chEng', [{ data: tele.gimB, color: steel }, { data: tele.gim, color: cool }], -12, 12);
    drawChart('chAlt', [{ data: tele.alt, color: steel }], 0, 1600);
    drawChart('chSink', [{ data: tele.sink, color: flame }], -5, 80);
    drawChart('chAng', [{ data: tele.ang, color: steel }], -10, 130);
    drawChart('chRate', [{ data: tele.rate, color: cool }], -30, 40);
    drawChart('chArm', [{ data: tele.pinN, color: flame }, { data: tele.armN, color: steel }], 0, 1);
    drawHV();
    planView.reset();
    teleDrawn = ok;
  }
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const fixed = (v, digits) => { const s = v.toFixed(digits); return Number(s) === 0 ? (0).toFixed(digits) : s; };      // never "-0.0"
  const signed = (v, digits) => { const s = Math.abs(v).toFixed(digits); return Number(s) === 0 ? s : (v > 0 ? '+' : '−') + s; };
  const UNIT = (value, unit) => value + ' ' + unit;
  function paintTele() {
    if (!teleDrawn) drawTele();
    tl.panel.style.setProperty('--ph', (t / END * 100).toFixed(2) + '%');
    const T = C.T;

    // flaps
    const ff = pose.flaps.fwd / DEG, fa = pose.flaps.aft / DEG;
    put(tl.flapF, ff.toFixed(0) + '°'); put(tl.flapA, fa.toFixed(0) + '°');
    tl.flapFm.style.width = clamp(ff / 80 * 100, 0, 100).toFixed(1) + '%';
    tl.flapAm.style.width = clamp(fa / 80 * 100, 0, 100).toFixed(1) + '%';
    put(tl.flapState, t < T.FLIP - 0.4 ? '펼침 · 자세 미세 조정' : t < E[6] ? '후방 접는 중' : t < E[7] ? '전방 펼침 유지' : t < E[9] ? '전방 접는 중' : '모두 접힘 · 고정');

    // nozzles
    let burning = 0, sum = 0, maxB = 0;
    nozzleAngles(pose);
    for (let i = 0; i < 3; i++) {
      const t0 = choreo.engineOn[i], th = pose.throttle[i];
      if (th > 0.005) burning++;
      sum += th; maxB = Math.max(maxB, Math.abs(nz[i].b));
      const pct = Math.round(th * 100) + '%';
      const tilt = ' · ' + signed(nz[i].a / DEG, 1) + '° / ' + signed(nz[i].b / DEG, 1) + '°';
      put(tl.eng[i], t < t0 ? '대기' : pose.startup[i] > 0 ? '시동 ' + pct + tilt : th > 0.005 ? '연소 ' + pct + tilt : '정지');
    }
    put(tl.thrAll, Math.round(sum / 3 * 100) + '% · ' + burning + '기');
    put(tl.gim, signed(pose.gimbal / DEG, 1) + '° · ±' + (maxB / DEG).toFixed(1) + '°');
    if (nozView) { nozView.set(nz, pose.throttle, pose.flaps.aft); nozView.draw(); }
    put(tl.engState, t < T.IGNITE ? '점화 전' : t < T.FLIP ? '차례로 점화' : t < E[10] ? burning + '기 연소 · 플립' : t < T.CATCH ? burning + '기 연소 · 감속' : burning ? burning + '기 연소 · 포획' : '정지');

    // attitude and speed
    put(tl.fPos, UNIT(fixed(pose.pos.x, 0) + ' · ' + fixed(pose.pos.y, 0) + ' · ' + fixed(pose.pos.z, 0), 'm'));
    put(tl.fRot, signed(pose.roll / DEG, 1) + '° · ' + fixed(pose.angle / DEG, 1) + '° · 0.0°');
    put(tl.fAlt, UNIT(String(Math.round(pose.altitude)), 'm'));
    put(tl.fSink, UNIT(fixed(-pose.vel.y, 1), 'm/s'));
    put(tl.fAng, (pose.angle / DEG).toFixed(1) + '°');
    put(tl.fRate, UNIT(signed(pose.angRate / DEG, 1), '°/s'));
    put(tl.fltState, CAPTIONS[pose.phase][0]);
    put(tl.fHV, Math.round(pose.altitude) + ' m · ' + fixed(-pose.vel.y, 1) + ' m/s');
    tl.hvBox.style.setProperty('--hx', (clamp(-pose.vel.y / HV.vMax, 0, 1) * 100).toFixed(2) + '%');
    tl.hvBox.style.setProperty('--hy', (100 - clamp(pose.altitude / HV.hMax, 0, 1) * 100).toFixed(2) + '%');

    // sequence and catch tower
    paintSeq();
    const open = armOpenDeg(pose), above = pinGap(pose), aft = aftGap(pose);
    put(tl.twAng, open.toFixed(1) + '° · ' + open.toFixed(1) + '°');
    put(tl.twGap, (2 * railInnerZ(open, C.CATCH.x)).toFixed(1) + ' m');
    put(tl.twPin, t >= T.CATCH ? '0.0 m · 닿음' : signed(above, 1) + ' m');
    put(tl.twAft, signed(aft, 1) + ' m');
    put(tl.twState, t >= T.CATCH ? '하중 지지' : pose.arms > 0.98 ? '닫힘 · 접촉 대기' : pose.arms > 0.02 ? '닫는 중' : '개방 대기');
    planView.draw(pose);
  }
  const boosterRoot = $('teleBooster');
  const boosterPanel = safe('booster panel', () => createBoosterPanel(boosterRoot, boosterChoreo, (at) => { openStage(); seek(at); hud(true); wake(); }), { paint() {}, redraw() {} });
  const flightRoot = $('teleFlight'), flightPanel = createFlightPanel(flightRoot, (at) => { openStage(); seek(at); hud(true); wake(); });
  function paintPanel() { if (ch === CH.ship) paintTele(); else if (ch === CH.booster) boosterPanel.paint(ch.pose); else flightPanel.paint(ch.pose); }
  function setTele(v) {
    teleOn = !!v;
    tl.panel.hidden = !teleOn || ch !== CH.ship;
    boosterRoot.hidden = !teleOn || ch !== CH.booster;
    flightRoot.hidden = !teleOn || !ch.panel;
    if (ch.panel) flightPanel.show(ch);
    tl.btn.setAttribute('aria-pressed', String(teleOn));
    if (teleOn) { teleDrawn = false; boosterPanel.redraw(); paintPanel(); }
  }
  tl.btn.addEventListener('click', () => { setTele(!teleOn); wake(); });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => { if (teleOn && ch === CH.ship) drawTele(); }).observe(tl.panel);
    new ResizeObserver(() => { if (teleOn && ch === CH.booster) { boosterPanel.redraw(); boosterPanel.paint(ch.pose); } }).observe(boosterRoot);
  }

  // ── transport ─────────────────────────────────────────────────────────────
  const ICON_PLAY = 'M7 4.5v15l13-7.5z', ICON_PAUSE = 'M6.5 5h4v14h-4zM13.5 5h4v14h-4z', ICON_REPLAY = 'M12 5a7 7 0 1 1-6.6 4.7l1.9.7A5 5 0 1 0 12 7v3L7.5 6 12 2z';
  function paintPlay() {
    const atEnd = ch === CH.ship && t >= END - 0.005;
    el.playIcon.setAttribute('d', playing ? ICON_PAUSE : atEnd ? ICON_REPLAY : ICON_PLAY);
    el.play.setAttribute('aria-label', playing ? '일시정지' : atEnd ? '처음부터 다시 재생' : '재생');
  }
  function seek(v) { t = clamp(v, 0, ch.end); prevT = t; setCard(0); ch.choreo.sample(t, ch.pose); dirty = true; paintPlay(); }
  // put a chapter on screen, at time `at` of its own timeline
  function setChapter(id, at) {
    ch = CH[id] || CH.ship;
    const isShip = ch === CH.ship;
    guard('audio', () => audio.setTimeline(ch.T));
    el.scrub.max = String(ch.end); el.tEnd.textContent = fmt(ch.end);
    el.sub.textContent = ch.sub; el.attPath.setAttribute('d', ch.glyph);
    el.lampBox.hidden = !isShip; el.roEng.hidden = isShip; el.ghosts.hidden = !isShip;
    el.chapters.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.chapter === ch.id)));
    paintMarks(); nameCams();
    shownPhase = '';
    seek(at || 0);
    setTele(teleOn);
  }
  // the card between chapters (`to` = the one it announces): over the end of one, then over the start of the next
  function setCard(v, to) {
    if (to) { el.cardTitle.textContent = to.card[0]; el.cardLine.textContent = to.card[1]; }
    if ((v > 0) !== (card > 0)) { el.card.classList.toggle('is-up', v > 0); el.card.setAttribute('aria-hidden', String(!(v > 0))); }
    card = v;
  }
  function openStage() {                          // playback or scrubbing has begun: the opening card goes
    if (started) return;
    started = true; el.poster.hidden = true; el.caption.hidden = false;
  }
  function setPlaying(v) {
    v = !!v;
    if (v && ch === CH.ship && t >= END - 0.005) { setChapter('launch', 0); black = Math.max(black, 0.85); }      // the whole story again
    if (v && !started) {
      started = true;
      el.poster.style.opacity = '0';
      setTimeout(() => { el.poster.hidden = true; }, 520);
      el.caption.hidden = false;
    }
    playing = v;
    perf.settle = 0;
    paintPlay(); wake(); dirty = true;
  }
  const togglePlay = () => setPlaying(!playing);

  function setCam(name) {
    if (!camLabel[name]) return;
    camName = name;
    el.cams.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cam === name)));
    dirty = true; hud(true);
  }
  // far above the site the same rigs stand elsewhere, and there is no photographer
  const HIGH_NAMES = { track: ['옆에서', '기체 옆을 나란히'], drone: ['멀리서', '두 단이나 기체 전체'], orbit: ['가까이', '기체 주위를 선회'], tower: ['위에서', '비스듬히 내려다봄'], pad: ['뒤에서', '엔진 쪽에서'] };
  function nameCams() {
    cams.list.forEach((c, i) => {
      const [label, hint] = (ch.space && HIGH_NAMES[c.id]) || [c.label, c.hint], b = $('cam-' + c.id);
      camLabel[c.id] = label; b.textContent = label; b.title = hint + ' (' + (i + 1) + ')';
      b.hidden = !!ch.space && (c.id === 'photo' || c.id === 'arms');
    });
    if (ch.space && (camName === 'photo' || camName === 'arms')) setCam('auto');
  }
  function enterFree() {
    if (camName === 'free') return;
    ch.cams.update(camName, t, rect.w / rect.h);    // make sure the rig we are leaving is current
    ch.cams.adoptFree(rect.w / rect.h);
    setCam('free');
  }
  // multi-exposure copies: 'off', 'past' (only the exposures already passed) or 'all' (the whole trail at once)
  const GHOST_MODES = ['off', 'past', 'all'], GHOST_TEXT = { off: '다중 노출', past: '다중 노출 · 지나온 자리', all: '다중 노출 · 전체' };
  function setGhosts(v) {
    ghostMode = GHOST_MODES.includes(v) ? v : v ? 'past' : 'off';
    el.ghosts.setAttribute('aria-pressed', String(ghostMode !== 'off'));
    el.ghosts.textContent = GHOST_TEXT[ghostMode];
    dirty = true;
  }
  const cycleGhosts = () => setGhosts(GHOST_MODES[(GHOST_MODES.indexOf(ghostMode) + 1) % GHOST_MODES.length]);
  function setFrame(v) { frame23 = !!v; el.frame.setAttribute('aria-pressed', String(frame23)); layout(); }
  function setSound(v) {
    if (v) guard('audio', () => audio.enable()); else guard('audio', () => audio.disable());
    const on = !!v && !guarded.audio;
    el.sound.setAttribute('aria-pressed', String(on));
    el.soundWave.setAttribute('opacity', on ? '1' : '0.35');
  }
  function setInfo(v) {
    infoOpen = !!v; el.info.hidden = !infoOpen;
    el.infoBtn.setAttribute('aria-pressed', String(infoOpen));
    wake();
  }
  const SPEEDS = [1, 0.5, 0.25, 2];
  function cycleSpeed() {
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    el.speed.textContent = speed + '×';
  }
  function toggleFull() {
    try {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (stage.requestFullscreen) { const p = stage.requestFullscreen(); if (p && p.catch) p.catch(() => {}); }
    } catch (_) {}
  }

  // controls fade away while the film plays and nobody is touching anything
  let idleTimer = 0, overBand = false;
  function wake() {
    if (!hudOff) stage.classList.remove('is-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (playing && !infoOpen && !overBand && !el.band.querySelector(':focus-visible')) stage.classList.add('is-idle');
    }, 2600);
  }

  // ── build the control strip ───────────────────────────────────────────────
  cams.list.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'text-btn'; b.id = 'cam-' + c.id; b.dataset.cam = c.id;
    b.textContent = c.label; b.title = c.hint + ' (' + (i + 1) + ')';
    b.setAttribute('aria-pressed', String(c.id === camName));
    b.addEventListener('click', () => { setCam(c.id); wake(); });
    el.cams.appendChild(b);
  });
  function paintMarks() {
    el.marks.textContent = '';
    const mark = (tag, at) => { const m = document.createElement(tag); m.style.left = (at / ch.end * 100) + '%'; el.marks.appendChild(m); };
    ch.choreo.phases.forEach((p) => { if (p.t > 0) mark('i', p.t); });
    ch.choreo.exposureTimes.forEach((te) => mark('u', te));
  }
  el.chapters.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-chapter]');
    if (!b) return;
    openStage(); setChapter(b.dataset.chapter, 0); hud(true); wake();
  });

  el.play.addEventListener('click', togglePlay);
  $('playBig').addEventListener('click', () => { setChapter('launch', 0); setPlaying(true); canvas.focus({ preventScroll: true }); });
  el.speed.addEventListener('click', cycleSpeed);
  el.ghosts.addEventListener('click', cycleGhosts);
  el.frame.addEventListener('click', () => setFrame(!frame23));
  el.sound.addEventListener('click', () => setSound(el.sound.getAttribute('aria-pressed') !== 'true'));
  el.full.addEventListener('click', toggleFull);
  el.infoBtn.addEventListener('click', () => setInfo(!infoOpen));
  el.scrub.addEventListener('pointerdown', () => { scrubbing = true; });
  el.scrub.addEventListener('input', () => {
    openStage();
    seek(parseFloat(el.scrub.value)); hud(true);
  });
  const endScrub = () => { scrubbing = false; };
  el.scrub.addEventListener('pointerup', endScrub);
  el.scrub.addEventListener('pointercancel', endScrub);
  el.scrub.addEventListener('change', endScrub);
  el.band.addEventListener('pointerenter', () => { overBand = true; wake(); });
  el.band.addEventListener('pointerleave', () => { overBand = false; wake(); });
  stage.addEventListener('pointermove', wake, { passive: true });
  stage.addEventListener('pointerdown', wake, { passive: true });

  // ── dragging the picture takes over the camera ────────────────────────────
  const pointers = new Map();
  let dragMoved = 0, pinch = 0;
  const pinchDist = () => { const a = [...pointers.values()]; return a.length < 2 ? 0 : Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) dragMoved = 0; else { pinch = pinchDist(); dragMoved = 99; }
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 1) {
      dragMoved += Math.abs(dx) + Math.abs(dy);
      if (dragMoved > 6) {
        enterFree();
        ch.cams.free.yaw -= dx * 0.005;
        ch.cams.free.pitch = clamp(ch.cams.free.pitch + dy * 0.004, -0.34, 1.45);
        dirty = true;
      }
    } else if (pointers.size === 2) {
      const d = pinchDist();
      if (pinch > 0 && d > 0) { enterFree(); ch.cams.free.dist = clamp(ch.cams.free.dist * pinch / d, 25, 4000); dirty = true; }
      pinch = d;
    }
  });
  const pointerEnd = (e) => {
    const had = pointers.delete(e.pointerId);
    if (had && pointers.size === 0 && e.type === 'pointerup' && dragMoved <= 6) {
      if (stage.classList.contains('is-idle')) wake(); else if (started) togglePlay();
    }
    if (pointers.size < 2) pinch = 0;
  };
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('pointercancel', pointerEnd);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    enterFree();
    ch.cams.free.dist = clamp(ch.cams.free.dist * Math.exp(e.deltaY * 0.0012), 25, 4000);
    dirty = true; wake();
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target && e.target.tagName) || '';
    const k = e.key;
    if (tag === 'INPUT' && k.startsWith('Arrow')) return;                 // the scrubber handles its own arrows
    if (tag === 'BUTTON' && (k === ' ' || k === 'Enter')) return;         // let buttons be buttons
    let used = true;
    if (k === ' ' || k === 'k' || k === 'K') togglePlay();
    else if (k === 'ArrowRight') { seek(t + (e.shiftKey ? 0.1 : 1)); }
    else if (k === 'ArrowLeft') { seek(t - (e.shiftKey ? 0.1 : 1)); }
    else if (k === 'Home') seek(0);
    else if (k === 'End') { setPlaying(false); seek(ch.end); }
    else if (k === '[' || k === ']') setChapter(nextOf(ch, k === '[' ? -1 : 1).id, 0);
    else if (k >= '0' && k <= '9') { const c = cams.list[(Number(k) + 9) % 10], b = c && $('cam-' + c.id); if (b && !b.hidden) setCam(c.id); }
    else if (k === 'c' || k === 'C') setFlow(!flowOn);
    else if (k === 'g' || k === 'G') { if (ch === CH.ship) cycleGhosts(); }
    else if (k === 't' || k === 'T') setTele(!teleOn);
    else if (k === 'm' || k === 'M') setSound(el.sound.getAttribute('aria-pressed') !== 'true');
    else if (k === 'f' || k === 'F') toggleFull();
    else if (k === 'h' || k === 'H') { hudOff = !hudOff; stage.classList.toggle('is-idle', hudOff); }
    else if (k === 'Escape' && infoOpen) setInfo(false);
    else used = false;
    if (used) {
      e.preventDefault();
      if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Home' || k === '[' || k === ']') openStage();
      if (!hudOff) wake();
      hud(true);
    }
  });

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setPlaying(false); });
  canvas.addEventListener('webglcontextrestored', () => { dirty = true; });

  // ── the loop ──────────────────────────────────────────────────────────────
  const perf = { ema: 16, settle: 0, clock: 0 };
  let last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const wall = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    prevT = t;
    if (playing) {
      if (card > 0) {
        const before = card;
        setCard(card + wall);
        if (before < CARD_CUT && card >= CARD_CUT) { const up = card; setChapter(nextOf(ch, 1).id, 0); setCard(up); }
        else if (card >= CARD_END) { setCard(0); black = 1; }
      } else t += wall * speed;
      if (t >= ch.end && card === 0) {
        t = ch.end;
        if (ch !== CH.ship) setCard(0.001, nextOf(ch, 1)); else { playing = false; paintPlay(); wake(); }
      }
      dirty = true;
    }
    if (black > 0) { black = Math.max(0, black - wall / 0.8); dirty = true; }

    if (dirty) {
      dirty = false;
      render();
      hud(false);
    }
    state.t = t; state.prevT = prevT; state.dt = t - prevT; state.playing = playing && card === 0; state.pose = ch.pose; state.camera = ch.cams.camera;
    guard('audio', () => audio.update(state));

    // ease the resolution down if this machine cannot keep up (and back up if it can)
    if (playing) {
      perf.settle += wall;
      if (perf.settle > 2.5) {
        perf.ema += (wall * 1000 - perf.ema) * 0.06;
        perf.clock += wall;
        if (perf.clock > 1.6) {
          perf.clock = 0;
          if (perf.ema > 24 && resScale > 0.5) { resScale = Math.max(0.5, resScale * 0.84); perf.ema = 16; perf.settle = 1.5; layout(); }
          else if (perf.ema < 11.5 && resScale < 1) { resScale = Math.min(1, resScale * 1.12); perf.ema = 16; perf.settle = 1.5; layout(); }
        }
      }
    }
  }

  // ── hooks for testing and for live updates of the published page ──────────
  window.__cine = {
    seek(v) { seek(v); hud(true); }, play() { setPlaying(true); }, pause() { setPlaying(false); },
    drawFlow: (g, x, y, w, h, o) => flow.draw(g, ch.id, ch.pose, x, y, w, h, o), flowLoaded: Promise.all([flow.loaded, gas.loaded]), data: (id) => dataOf(id), setFlow,
    setCam, setGhosts, setFrame, setTele, setSpeed(v) { speed = v; },
    setChapter(id, at) { setChapter(id, at); hud(true); },    // 'launch', 'staging', 'booster', 'entry' or 'ship' (up when the page opens)
    renderNow() { black = 0; render(); hud(true); },        // draw immediately, without waiting for the next animation frame
    layout,
    // development aid: draw time `at` through camera `cam` and return the picture as a JPEG data URL
    grab(at, cam, opts) {
      opts = opts || {};
      if (cam) setCam(cam);
      if (opts.ghosts !== undefined) setGhosts(opts.ghosts);
      if (typeof at === 'number') seek(at);
      black = 0; render(); hud(true);
      return canvas.toDataURL('image/jpeg', opts.q || 0.88);
    },
    state: () => ({
      t, playing, chapter: ch.id, card, end: ch.end, cam: camName, rig: lastRig, ghostsOn: ghostMode !== 'off', ghostMode, frame23, W, H, rect: { ...rect }, resScale,
      frameMs: perf.ema, problems: problems.slice(),
      calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      programs: renderer.info.programs ? renderer.info.programs.length : 0,
      phase: ch.pose.phase, altitude: ch.pose.altitude, speed: ch.pose.speed,
    }),
    ctx, scene, cams, post, choreo, renderer, chapters: CH,
  };
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) { try { hot.snapshot(() => ({ t, chapter: ch.id, cam: camName, ghosts: ghostMode, frame: frame23, started, tele: teleOn })); } catch (_) {} }

  const start = (saved) => {
    saved = saved || {};
    if (typeof saved.cam === 'string') setCam(saved.cam);
    if (saved.ghosts) setGhosts(saved.ghosts);
    if (saved.frame) frame23 = true, el.frame.setAttribute('aria-pressed', 'true');
    if (saved.started && typeof saved.t === 'number') { openStage(); setChapter(saved.chapter || 'ship', saved.t); }
    else {                                           // each drawn once behind the veil, so that it starts without a hitch
      layout();
      for (const [id, at] of [['launch', 8], ['staging', 10], ['booster', 8], ['entry', 28]]) { setChapter(id, at); render(); }
      setChapter('ship', END);
    }
    setTele(typeof saved.tele === 'boolean' ? saved.tele : stage.clientWidth >= 900);     // on by default where there is room
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(layout).observe(stage); else window.addEventListener('resize', layout);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(layout).observe($('band'));
    layout();
    paintPlay();
    render(); hud(true); dirty = true;
    stage.classList.remove('is-loading');
    const veil = $('loading');
    veil.classList.add('is-gone');
    setTimeout(() => { veil.hidden = true; }, 700);
    if (problems.length) console.warn('[cine] started with gaps:', problems.join(', '));
    requestAnimationFrame(frame);
  };
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
}

boot().catch((e) => {
  console.error(e);
  showFatal('장면을 만드는 중 문제가 생겼습니다. 페이지를 새로 열어 주세요.');
});
