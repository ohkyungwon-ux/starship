// ─────────────────────────────────────────────────────────────────────────────
// 07_flight_choreo.js — chapters 1, 2 and 4: launch, stage separation, and orbit
// to re-entry. Each has a timeline of its own, like the two catches.
//
// The launch is a small calculation: thrust and propellant are the figures SpaceX
// publishes; dry mass, specific impulse and drag are assumed (C.FLIGHT and ASSUMED
// below), and the direction of flight is scripted. The other two are animation:
// their event times are SpaceX's, their heights, speeds and turns are chosen.
//
// Chapters 2 and 4 are played near a local origin, far from the launch site; the
// height and speed shown on screen are carried separately in pose.altitude / speed.
// ─────────────────────────────────────────────────────────────────────────────

const flightPose = () => ({
  t: 0, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), angle: Math.PI / 2,
  vel: new THREE.Vector3(), speed: 0, altitude: 0, angRate: 0, roll: 0,
  throttle: [0, 0, 0], startup: [0, 0, 0],                       // the centre engines of the vehicle in charge
  mid: new Array(10).fill(0), midStartup: new Array(10).fill(0), outer: 0,         // the booster's other rings
  lit: 0, gimbal: 0, fins: [0, 0, 0], arms: 0, caught: 0, vent: 0, dip: 0, phase: '',
  ship: { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), angle: Math.PI / 2, throttle: [0, 0, 0], vac: 0, plasma: 0 },
});
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const flightKeyed = (pairs) => (t) => {
  if (t <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) if (t <= pairs[i][0]) return lerp(pairs[i - 1][1], pairs[i][1], smooth01(invLerp(pairs[i - 1][0], pairs[i][0], t)));
  return pairs[pairs.length - 1][1];
};
const flightRamp = (t, on, off, up, down) => smoothstep(on, on + up, t) * (1 - smoothstep(off, off + down, t));
const flightPhase = (phases, t) => { let id = phases[0].id; for (const p of phases) if (t >= p.t) id = p.id; return id; };
const setBoosterEngines = (p, centre, mid, outer) => {
  p.throttle.fill(centre); p.mid.fill(mid); p.outer = outer;
  p.lit = (centre > 0.005 ? 3 : 0) + (mid > 0.005 ? 10 : 0) + (outer > 0.005 ? 20 : 0);
};
const exhaustFrom = (sample, y, pose) => ({
  enginePos(t, out) { sample(t, pose); return out.set(pose.pos.x + Math.cos(pose.angle) * y, pose.pos.y + Math.sin(pose.angle) * y, pose.pos.z); },
  exhaustDir(t, out) { sample(t, pose); return out.set(-Math.cos(pose.angle), -Math.sin(pose.angle), 0); },
});

// ── 1. launch: both stages, from tower A ─────────────────────────────────────
function createLaunchChoreo() {
  const B = C.BOOSTER, T = C.FLIGHT.LAUNCH, G0 = 9.81;
  const PUBLISHED = { thrust: 8240e3 * G0, propellant: 3650e3 + 1600e3 };       // N, kg (spacex.com/vehicles/starship)
  const ASSUMED = { dry: 450e3, isp: 335, cd: 0.5 };                            // both stages and payload; sea level; whole stack
  const X0 = C.MOUNT.x, Y0 = C.MOUNT.topY + 0.55 - B.skirtY;                    // the skirt stands on the hold-down clamps
  const TILT = flightKeyed([[14.5, 0], [28, 7], [T.END, 12]]);                  // degrees off vertical, toward the sea

  const RATE = 100, N = Math.round((T.END - T.LIFTOFF) * RATE), tab = [];
  {
    let v = 0, x = X0, y = Y0, m = PUBLISHED.propellant + ASSUMED.dry;
    const flow = PUBLISHED.thrust / (ASSUMED.isp * G0);
    for (let i = 0; i <= N; i++) {
      const a = (90 - TILT(T.LIFTOFF + i / RATE)) * DEG;
      tab.push([x, y, v, m]);
      const drag = 0.5 * 1.2 * Math.exp(-y / 8500) * v * v * ASSUMED.cd * Math.PI * B.radius * B.radius;
      v += ((PUBLISHED.thrust - drag) / m - G0 * Math.sin(a)) / RATE;
      x += v * Math.cos(a) / RATE; y += v * Math.sin(a) / RATE; m -= flow / RATE;
    }
  }
  const at = (t, k) => { const f = clamp((t - T.LIFTOFF) * RATE, 0, N), i = Math.min(N - 1, Math.floor(f)); return tab[i][k] + (tab[i + 1][k] - tab[i][k]) * (f - i); };
  const phases = [{ id: 'count', t: 0 }, { id: 'ignition', t: T.IGNITE }, { id: 'liftoff', t: T.LIFTOFF }, { id: 'climb', t: 16 }, { id: 'away', t: 29 }];

  function sample(t, out) {
    const p = out || flightPose();
    t = clamp(t, 0, T.END); p.t = t;
    p.angle = (90 - TILT(t)) * DEG;
    p.pos.set(at(t, 0), at(t, 1), C.MOUNT.z);
    p.quat.setFromAxisAngle(AXIS_Z, p.angle - Math.PI / 2);
    p.speed = at(t, 2); p.vel.set(p.speed * Math.cos(p.angle), p.speed * Math.sin(p.angle), 0);
    p.angRate = -(TILT(t + 0.05) - TILT(t - 0.05)) / 0.1 * DEG;
    p.altitude = Math.max(0, p.pos.y + B.engineY * Math.sin(p.angle));
    const on = (k) => smoothstep(T.IGNITE + k * T.ENGINE_STAGGER, T.IGNITE + k * T.ENGINE_STAGGER + 0.9, t);
    setBoosterEngines(p, on(0), on(1), on(3));
    for (let i = 0; i < 3; i++) { const s = (t - T.IGNITE) / T.STARTUP_DUR; p.startup[i] = s > 0 && s < 1 ? s : 0; }
    p.midStartup.fill(0);
    p.ship.angle = p.angle; p.ship.quat.copy(p.quat);
    p.ship.pos.set(p.pos.x + C.STACK_Y * Math.cos(p.angle), p.pos.y + C.STACK_Y * Math.sin(p.angle), p.pos.z);
    p.phase = flightPhase(phases, t);
    return p;
  }
  return {
    sample, newPose: flightPose, ...exhaustFrom(sample, B.engineY, flightPose()), phases, duration: T.END, exposureTimes: [], exposureCount: 0,
    clock: (t) => t - T.LIFTOFF, published: PUBLISHED, assumed: ASSUMED, massAt: (t) => at(t, 3),
  };
}

// ── 2. stage separation: real time from T+2:12, seen from beside the falling stack ──
function createStagingChoreo() {
  const B = C.BOOSTER, S = C.FLIGHT.STAGING, SY = C.STACK_Y;
  const HEAD = 24 * DEG, V0 = 1500, H0 = 65e3, G = 9.6;                        // heading above the horizon, speed and height at t = 0
  const main = (t) => 1 - smoothstep(S.MECO, S.MECO + 0.5, t);                  // all but the centre three stop
  const shipLevel = (t) => smoothstep(S.IGNITE, S.IGNITE + 0.6, t), vacLevel = (t) => smoothstep(S.IGNITE + 0.7, S.IGNITE + 1.4, t);   // three inner engines, then the three vacuum ones
  const back = (t) => smoothstep(S.BOOSTBACK, S.BOOSTBACK + 0.8, t);
  const turn = (t) => HEAD + (176 * DEG - HEAD) * smooth01(invLerp(S.SEP + 0.7, 19.0, t));

  // both stages in a frame that falls freely with the stack
  const RATE = 100, N = Math.round(S.END * RATE), bt = [], st = [];
  {
    let b = [0, 0, 0, 0], s = null, h = H0, vy = V0 * Math.sin(HEAD);
    for (let i = 0; i <= N; i++) {
      const t = i / RATE, ang = turn(t), joined = t < S.SEP;
      if (joined) s = [b[0] + SY * Math.cos(HEAD), b[1] + SY * Math.sin(HEAD), b[2], b[3]];
      bt.push([...b, h, vy]); st.push(s.slice());
      const push = joined ? 16 * main(t) + 2 : 0;
      const kick = !joined && t < S.SEP + 1.2 ? -3.5 : 0;                       // the ship's exhaust on the dome
      const burn = joined ? 0 : 19 * back(t);
      const bx = (push + kick) * Math.cos(HEAD) + burn * Math.cos(ang), by = (push + kick) * Math.sin(HEAD) + burn * Math.sin(ang);
      const sa = joined ? push : 8.8 * shipLevel(t);
      b = [b[0] + b[2] / RATE, b[1] + b[3] / RATE, b[2] + bx / RATE, b[3] + by / RATE];
      s = [s[0] + s[2] / RATE, s[1] + s[3] / RATE, s[2] + sa * Math.cos(HEAD) / RATE, s[3] + sa * Math.sin(HEAD) / RATE];
      vy += (by - G) / RATE; h += vy / RATE;
    }
  }
  const at = (tab, t, k) => { const f = clamp(t * RATE, 0, N), i = Math.min(N - 1, Math.floor(f)); return tab[i][k] + (tab[i + 1][k] - tab[i][k]) * (f - i); };
  const phases = [{ id: 'ascent', t: 0 }, { id: 'meco', t: S.MECO }, { id: 'hot', t: S.IGNITE }, { id: 'flip', t: S.SEP + 0.7 }, { id: 'boostback', t: S.BOOSTBACK }];

  function sample(t, out) {
    const p = out || flightPose();
    t = clamp(t, 0, S.END); p.t = t;
    p.angle = turn(t); p.angRate = (turn(t + 0.02) - turn(t - 0.02)) / 0.04;
    p.pos.set(at(bt, t, 0), at(bt, t, 1), 0);
    p.quat.setFromAxisAngle(AXIS_Z, p.angle - Math.PI / 2);
    p.vel.set(V0 * Math.cos(HEAD) + at(bt, t, 2), at(bt, t, 5), 0); p.speed = p.vel.length();
    p.altitude = at(bt, t, 4);
    const joined = 1 - smoothstep(S.SEP, S.SEP + 0.4, t);
    setBoosterEngines(p, Math.max(0.55 * joined, 0.3, 0.9 * back(t)), Math.max(main(t), 0.9 * back(t)), main(t));
    p.startup.fill(0); p.midStartup.fill(0);
    const busy = smoothstep(S.SEP + 1, S.SEP + 3, t);
    for (let i = 0; i < 3; i++) p.fins[i] = busy * 7 * Math.sin(1.1 * t + 2 * i) * DEG;
    const s = p.ship;
    s.angle = HEAD; s.quat.setFromAxisAngle(AXIS_Z, HEAD - Math.PI / 2);
    s.pos.set(at(st, t, 0), at(st, t, 1), 0);
    s.vac = vacLevel(t); s.throttle.fill(0.9 * shipLevel(t)); s.plasma = 0;
    p.phase = flightPhase(phases, t);
    return p;
  }
  return {
    sample, newPose: flightPose, ...exhaustFrom(sample, B.engineY, flightPose()), phases, duration: S.END, exposureTimes: [], exposureCount: 0,
    clock: (t) => 140 - S.IGNITE + t,                                           // hot staging at T+2:20
  };
}

// ── 4. orbit to re-entry: four moments of 22 hours, joined by short fades ─────
function createEntryChoreo() {
  const E = C.FLIGHT.ENTRY, H = (h, m, s) => h * 3600 + m * 60 + s;
  // [start, mission time there, mission seconds per second on screen]: SpaceX's times, sped up inside each scene
  const SCENES = [[0, H(0, 25, 55), 3], [E.DEPLOY, H(0, 34, 47), 2423 / 8], [E.DEORBIT, H(21, 35, 26), 2], [E.ENTRY, H(22, 10, 1), 50]];
  const nth = (t) => { let k = 0; SCENES.forEach((s, i) => { if (t >= s[0]) k = i; }); return k; };
  const speed = flightKeyed([[0, 7560], [6, 7780], [E.DEORBIT, 7780], [22, 7700], [E.ENTRY + 3, 7650], [31, 5600], [E.END, 1700]]);
  const height = flightKeyed([[0, 188e3], [E.DEORBIT, 190e3], [22.9, 188e3], [E.ENTRY, 105e3], [30, 72e3], [E.END, 46e3]]);
  const entryAngle = flightKeyed([[E.ENTRY, 62], [27, 66], [E.END, 58]]);
  const phases = [{ id: 'insert', t: 0 }, { id: 'deploy', t: E.DEPLOY }, { id: 'deorbit', t: E.DEORBIT }, { id: 'entry', t: E.ENTRY }, { id: 'plasma', t: 26.5 }];

  function sample(t, out) {
    const p = out || flightPose();
    t = clamp(t, 0, E.END); p.t = t;
    const k = nth(t);
    const deg = k < 2 ? 1.5 * Math.sin(0.3 * t) : k === 2 ? 180 + Math.sin(0.4 * t) : entryAngle(t) + 1.2 * Math.sin(0.9 * t) + 0.4 * Math.sin(2.7 * t);
    p.angle = deg * DEG; p.pos.set(0, 0, 0);
    p.quat.setFromAxisAngle(AXIS_Z, p.angle - Math.PI / 2);
    p.speed = speed(t); p.altitude = height(t);
    p.vel.set(p.speed, 0, 0); p.angRate = 0;
    const one = k === 0 ? 0.55 * flightRamp(t, 0.33, 7.0, 0.3, 0.3) : k === 2 ? 0.55 * flightRamp(t, E.DEORBIT + 0.5, E.DEORBIT + 5.5, 0.3, 0.3) : 0;
    p.throttle[0] = one; p.throttle[1] = 0; p.throttle[2] = 0; p.startup.fill(0);      // one sea-level Raptor for both burns
    p.lit = one > 0.005 ? 1 : 0;
    const s = p.ship;
    s.pos.copy(p.pos); s.quat.copy(p.quat); s.angle = p.angle; s.vac = 0;
    for (let i = 0; i < 3; i++) s.throttle[i] = p.throttle[i];
    s.plasma = k === 3 ? smoothstep(E.ENTRY + 1, E.ENTRY + 6, t) * (1 - 0.85 * smoothstep(33, E.END, t)) : 0;
    p.deploy = k === 1 ? t - E.DEPLOY : -1;
    p.flapFwd = (k === 3 ? 28 + 6 * Math.sin(1.3 * t) + 3 * Math.sin(3.1 * t) : 0) * DEG;
    p.flapAft = (k === 3 ? 26 + 6 * Math.sin(1.3 * t + 2.2) + 3 * Math.sin(2.7 * t) : 0) * DEG;
    let dip = 0;                                                                // to black and back at each jump in time
    for (let i = 1; i < SCENES.length; i++) dip = Math.max(dip, 1 - smoothstep(0.05, 0.55, Math.abs(t - SCENES[i][0])));
    p.dip = dip;
    p.phase = flightPhase(phases, t);
    return p;
  }
  return {
    sample, newPose: flightPose, ...exhaustFrom(sample, C.SHIP.engineY, flightPose()), phases, duration: E.END, exposureTimes: [], exposureCount: 0,
    clock: (t) => { const s = SCENES[nth(t)]; return s[1] + (t - s[0]) * s[2]; }, sceneStarts: SCENES.map((s) => s[0]),
  };
}

// mission clock text: seconds after liftoff -> "T+2:20", "T+22:32:09", "T−0:04"
function missionClock(sec) {
  const s = Math.floor(Math.abs(sec) + (sec < 0 ? 0.999 : 0)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, two = (v) => String(v).padStart(2, '0');
  return (sec < 0 && s > 0 ? 'T−' : 'T+') + (h ? h + ':' + two(m) : m) + ':' + two(s % 60);
}

// seconds after liftoff at a moment of a chapter: SpaceX puts the booster's landing burn at T+6:04 and the ship's at T+22:31:51
function chapterClock(id, choreo) {
  if (id === 'booster') return (t) => 364 + t - C.BOOSTER.T.IGNITE;
  if (id === 'ship') return (t) => 22 * 3600 + 31 * 60 + 51 + t - C.T.IGNITE;
  return choreo.clock;
}
