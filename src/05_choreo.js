// ─────────────────────────────────────────────────────────────────────────────
// 05_choreo.js — the choreography: where the vehicle is, and how it is posed,
// at every moment of the 40-second film.
//
// This is keyframe animation, not simulation. The fifteen key poses below were
// measured off the reference photograph (each exposure's position and tilt,
// unprojected through the fitted camera in C.PHOTO_CAM onto the plane z = 0).
// A spline joins them; an ease curve sets the pace along it.
// ─────────────────────────────────────────────────────────────────────────────

function createChoreo(ctx) {
  const T = C.T;

  // ── key poses from the photograph: [x, y, nose angle in degrees from +X] ──
  // The first six lie on one straight, evenly spaced line (the steady fall).
  const STEP = [23.7, -89.26];
  const G1 = [-388.2, 1183.0];
  const KEYS = [];
  for (let k = 0; k < 6; k++) KEYS.push([G1[0] + STEP[0] * k, G1[1] + STEP[1] * k, 4.4 - 0.1 * k]);
  KEYS.push(
    [-237.8, 648.1, 6.6],
    [-190.0, 562.9, 23.5],
    [-130.9, 486.0, 62.2],
    [-72.4, 421.3, 101.3],
    [-20.6, 365.3, 122.4],
    [41.6, 271.3, 123.8],
    [61.1, 203.7, 117.6],
    [46.6, 167.9, 91.5],
    [C.CATCH.x, C.CATCH.y, 90.0],
  );
  const N_EXPOSURES = KEYS.length;                       // 15

  // ── path: centripetal Catmull-Rom through start, the 15 poses and one
  //    helper point that makes the last metres onto the arms near-vertical ──
  const START = [G1[0] - 4 * STEP[0], G1[1] - 4 * STEP[1]];          // where the film opens
  const ABOVE_CATCH = [C.CATCH.x + 1.3, C.CATCH.y + 12.5];
  const pts = [START];
  for (let k = 0; k < 14; k++) pts.push([KEYS[k][0], KEYS[k][1]]);
  pts.push(ABOVE_CATCH, [KEYS[14][0], KEYS[14][1]]);
  // index in pts of each exposure (1-based exposure k -> pts index)
  const exposureIndex = []; for (let k = 0; k < 14; k++) exposureIndex.push(k + 1); exposureIndex.push(pts.length - 1);
  const ABOVE_INDEX = pts.length - 2;

  const phantomHead = [START[0] - STEP[0], START[1] - STEP[1]];
  const phantomTail = [C.CATCH.x, C.CATCH.y - 14];
  const ctrl = [phantomHead, ...pts, phantomTail];

  function crPoint(p0, p1, p2, p3, u, out) {
    const d01 = Math.pow(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), 0.5) || 1e-3;
    const d12 = Math.pow(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), 0.5) || 1e-3;
    const d23 = Math.pow(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]), 0.5) || 1e-3;
    const t0 = 0, t1 = d01, t2 = t1 + d12, t3 = t2 + d23;
    const t = t1 + (t2 - t1) * u;
    for (let i = 0; i < 2; i++) {
      const A1 = (t1 - t) / (t1 - t0) * p0[i] + (t - t0) / (t1 - t0) * p1[i];
      const A2 = (t2 - t) / (t2 - t1) * p1[i] + (t - t1) / (t2 - t1) * p2[i];
      const A3 = (t3 - t) / (t3 - t2) * p2[i] + (t - t2) / (t3 - t2) * p3[i];
      const B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2;
      const B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3;
      out[i] = (t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2;
    }
    return out;
  }

  // Dense polyline with cumulative arc length.
  const SUB = 96;
  const segCount = pts.length - 1;
  const polyX = new Float64Array(segCount * SUB + 1);
  const polyY = new Float64Array(segCount * SUB + 1);
  const polyS = new Float64Array(segCount * SUB + 1);
  {
    const tmp = [0, 0];
    let n = 0;
    for (let s = 0; s < segCount; s++) {
      for (let j = 0; j < SUB; j++) {
        crPoint(ctrl[s], ctrl[s + 1], ctrl[s + 2], ctrl[s + 3], j / SUB, tmp);
        polyX[n] = tmp[0]; polyY[n] = tmp[1]; n++;
      }
    }
    polyX[n] = pts[segCount][0]; polyY[n] = pts[segCount][1];
    for (let i = 1; i <= n; i++) polyS[i] = polyS[i - 1] + Math.hypot(polyX[i] - polyX[i - 1], polyY[i] - polyY[i - 1]);
  }
  const POLY_N = polyS.length;
  const sAtPoint = (index) => polyS[index * SUB];          // arc length at control point `index` of pts
  const S_TOTAL = polyS[POLY_N - 1];

  function posAtS(s, out) {
    if (s <= 0) { out[0] = polyX[0]; out[1] = polyY[0]; return out; }
    if (s >= S_TOTAL) { out[0] = polyX[POLY_N - 1]; out[1] = polyY[POLY_N - 1]; return out; }
    let lo = 0, hi = POLY_N - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (polyS[mid] <= s) lo = mid; else hi = mid; }
    const f = (s - polyS[lo]) / (polyS[hi] - polyS[lo] || 1);
    out[0] = polyX[lo] + (polyX[hi] - polyX[lo]) * f;
    out[1] = polyY[lo] + (polyY[hi] - polyY[lo]) * f;
    return out;
  }

  // ── monotone cubic interpolation (Fritsch–Carlson) for all animation tracks ──
  function track(xs, ys) {
    const n = xs.length, d = new Array(n - 1), m = new Array(n);
    for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
      if (h > 9) { const k = 3 / Math.sqrt(h); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
    }
    return function (x) {
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
      const h = xs[hi] - xs[lo], u = (x - xs[lo]) / h, u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * ys[lo] + (u3 - 2 * u2 + u) * h * m[lo] + (-2 * u3 + 3 * u2) * ys[hi] + (u3 - u2) * h * m[hi];
    };
  }

  // ── pacing: steady until the flip begins, then an ease-out onto the arms ──
  const T_STEADY_END = T.FLIP;                       // exposure 6
  const S_STEADY_END = sAtPoint(exposureIndex[5]);
  const V0 = S_STEADY_END / T_STEADY_END;            // steady pace along the path
  const T_EASE = T.CATCH - T_STEADY_END;
  const S_EASE = S_TOTAL - S_STEADY_END;
  const EX = [0, 0.15, 0.35, 0.55, 0.75, 0.88, 0.95, 1.0];
  const easeA = track(EX, [1, 0.985, 0.90, 0.70, 0.40, 0.17, 0.06, 0.02]);
  const easeB = track(EX, [1, 0.970, 0.80, 0.54, 0.27, 0.11, 0.045, 0.02]);
  const EASE_N = 2048;
  const easeTable = new Float64Array(EASE_N + 1);
  {
    const integrate = (fn) => { let acc = 0; const h = 1 / EASE_N; for (let i = 0; i < EASE_N; i++) acc += 0.5 * (fn(i * h) + fn((i + 1) * h)) * h; return acc; };
    const IA = integrate(easeA), IB = integrate(easeB);
    const want = S_EASE / (V0 * T_EASE);             // makes the pace continuous where the ease begins
    const mix = clamp((IA - want) / (IA - IB), 0, 1);
    const pace = (x) => easeA(x) * (1 - mix) + easeB(x) * mix;
    const h = 1 / EASE_N;
    for (let i = 0; i < EASE_N; i++) easeTable[i + 1] = easeTable[i] + 0.5 * (pace(i * h) + pace((i + 1) * h)) * h;
    const total = easeTable[EASE_N];
    for (let i = 0; i <= EASE_N; i++) easeTable[i] /= total;
  }
  function sAtTime(t) {
    if (t <= 0) return 0;
    if (t <= T_STEADY_END) return V0 * t;
    if (t >= T.CATCH) return S_TOTAL;
    const x = (t - T_STEADY_END) / T_EASE * EASE_N, i = Math.floor(x), f = x - i;
    return S_STEADY_END + S_EASE * (easeTable[i] + (easeTable[Math.min(i + 1, EASE_N)] - easeTable[i]) * f);
  }
  function timeAtS(s) {
    if (s <= S_STEADY_END) return s / V0;
    if (s >= S_TOTAL) return T.CATCH;
    let lo = T_STEADY_END, hi = T.CATCH;
    for (let i = 0; i < 40; i++) { const mid = 0.5 * (lo + hi); if (sAtTime(mid) < s) lo = mid; else hi = mid; }
    return 0.5 * (lo + hi);
  }

  // Times at which the film passes each photographed pose.
  const exposureTimes = exposureIndex.map((idx) => timeAtS(sAtPoint(idx)));
  exposureTimes[N_EXPOSURES - 1] = T.CATCH;
  const tAbove = timeAtS(sAtPoint(ABOVE_INDEX));
  const E = exposureTimes;

  // ── animation tracks keyed on those times ──
  const angleTrack = track(
    [0, ...E.slice(0, 14), tAbove, T.CATCH],
    [4.4, ...KEYS.slice(0, 14).map((k) => k[2]), 90.4, 90.0],
  );
  // overall flame level (drives flame length only). Kept inside 40-100 %, the throttle range the published
  // engine figures give, so the readout never shows a level a running engine could not hold.
  const flameTrack = track(
    [T.IGNITE, E[5], E[6], E[7], E[8], E[9], E[10], E[11], E[12], E[13], tAbove, T.CATCH],
    [0.40, 0.40, 0.42, 0.46, 0.50, 0.55, 0.62, 0.75, 0.95, 0.62, 0.62, 0.55],
  );
  const gimbalTrack = track(
    [E[5], E[6], E[7], E[8], E[9], E[10], E[11], E[12], 0.5 * (E[12] + E[13]), E[13], tAbove, T.CATCH],
    [0.0, -0.14, -0.16, -0.05, 0.14, 0.08, 0.02, 0.10, -0.02, -0.07, 0.0, 0.0],
  );
  const flapFwdTrack = track([0, E[5] - 0.2, E[6], E[7], E[8], E[9], E[10], T.CATCH], [0.30, 0.30, 0.06, 0.05, 0.45, 1.05, 1.15, 1.0]);
  const flapAftTrack = track([0, E[5] - 0.2, E[6], E[7], T.CATCH], [0.42, 0.42, 1.30, 1.36, 1.32]);
  // Engine order, as the broadcast's engine indicator shows it. Index 0 is the centre engine that sits alone on its
  // side of the triangle; 1 and 2 are the pair. The pair lights first, then the lone one; the lone one shuts down
  // part-way through the descent, one of the pair a few seconds before contact, and the last once the arms hold the ship.
  const ENGINE_ON = [T.IGNITE + 2 * T.ENGINE_STAGGER, T.IGNITE, T.IGNITE + T.ENGINE_STAGGER];
  const ENGINE_OFF = [T.IGNITE + T.SINGLE_OFF, T.IGNITE + T.PAIR_OFF, T.CUTOFF];

  const tmp2 = [0, 0];
  const PIN = C.SHIP.catchPinY;

  // Position (x, y) of the body centre and the nose angle (radians) at time t.
  function core(t, out) {
    t = clamp(t, 0, T.END);
    posAtS(sAtTime(t), tmp2);
    let x = tmp2[0], y = tmp2[1];
    let ang = angleTrack(t) * DEG;
    if (t < T.FLIP + 1.0) {
      // slow breathing of the attitude during the fall
      const w = 1 - smoothstep(T.FLIP - 0.6, T.FLIP + 1.0, t);
      ang += w * (1.3 * Math.sin(2.2 * t + 0.4) + 0.6 * Math.sin(5.6 * t + 1.7)) * DEG;
    }
    if (t > T.CATCH) {
      // hanging from the pins: all but still, as on the broadcast
      const tau = t - T.CATCH;
      const sway = 0.06 * DEG * Math.exp(-0.32 * tau) * Math.sin(1.9 * tau);
      ang += sway;
      x = C.CATCH.x + PIN * Math.sin(sway);
      y = C.CATCH.y + PIN - PIN * Math.cos(sway);
    }
    out[0] = x; out[1] = y; out[2] = ang;
    return out;
  }

  const c3 = [0, 0, 0], c3b = [0, 0, 0];
  const qZ = new THREE.Quaternion(), qRoll = new THREE.Quaternion();
  const AX_Z = new THREE.Vector3(0, 0, 1), AX_Y = new THREE.Vector3(0, 1, 0);

  function newPose() {
    return {
      t: 0, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), angle: 0,
      vel: new THREE.Vector3(), speed: 0, altitude: 0, angRate: 0, roll: 0,
      throttle: [0, 0, 0], startup: [0, 0, 0], gimbal: 0,
      flaps: { fwd: 0, aft: 0 }, arms: 0, caught: 0, vent: 0, phase: 'descent',
    };
  }

  function sample(t, out) {
    const p = out || newPose();
    t = clamp(t, 0, T.END);
    p.t = t;
    core(t, c3);
    p.pos.set(c3[0], c3[1], 0);
    p.angle = c3[2];

    // orientation: tilt in the plane, plus a breath of roll during the fall
    const roll = (1 - smoothstep(T.IGNITE, T.FLIP + 1.5, t)) * 1.6 * DEG * Math.sin(1.3 * t + 0.5);
    qZ.setFromAxisAngle(AX_Z, c3[2] - Math.PI / 2);
    qRoll.setFromAxisAngle(AX_Y, roll);
    p.quat.copy(qZ).multiply(qRoll);
    p.roll = roll;                                    // rad, the animated roll about the long axis

    // pace along the path (for the on-screen readout and the sound)
    const h = 0.03, ta = Math.max(0, t - h), tb = Math.min(T.END, t + h);
    core(ta, c3b); const ax = c3b[0], ay = c3b[1], aa = c3b[2];
    core(tb, c3b);
    p.vel.set((c3b[0] - ax) / (tb - ta), (c3b[1] - ay) / (tb - ta), 0);
    p.angRate = (c3b[2] - aa) / (tb - ta);            // rad/s, how fast the pose is turning in the animation
    p.speed = p.vel.length();
    p.altitude = Math.max(0, c3[1] + C.SHIP.engineY * Math.sin(c3[2]));

    // flames
    const level = flameTrack(t);
    const cut = 1 - smoothstep(T.CUTOFF - 0.25, T.CUTOFF, t);
    for (let i = 0; i < 3; i++) {
      const t0 = ENGINE_ON[i];
      const on = smoothstep(t0, t0 + 0.5, t) * (1 - smoothstep(ENGINE_OFF[i] - 0.3, ENGINE_OFF[i], t));
      p.throttle[i] = level * on;
      const s = (t - t0) / T.STARTUP_DUR;
      p.startup[i] = s > 0 && s < 1 ? s : 0;
    }
    p.gimbal = t < E[5] ? 0 : gimbalTrack(t) * cut;

    // flaps: held part-open and working during the fall, then folded away
    const flutter = 1 - smoothstep(T.FLIP - 0.4, T.FLIP + 0.6, t);
    p.flaps.fwd = flapFwdTrack(t) + flutter * (0.09 * Math.sin(2.1 * t) + 0.04 * Math.sin(6.3 * t + 2.0));
    p.flaps.aft = flapAftTrack(t) + flutter * (0.08 * Math.sin(2.7 * t + 1.0) + 0.04 * Math.sin(5.1 * t + 0.3));

    // tower arms: open until the tail flaps are well below them, shut just as the pins come down on the rails
    p.arms = smoothstep(T.CATCH - 2.9, T.CATCH - 0.2, t);
    p.caught = smoothstep(T.CATCH - 0.05, T.CATCH + 0.1, t);
    p.vent = smoothstep(T.CATCH + 0.8, T.CATCH + 2.6, t);

    p.phase = t < T.IGNITE ? 'descent' : t < T.FLIP ? 'ignition' : t < E[10] ? 'flip' : t < T.CATCH ? 'landing' : t < T.CATCH + 1.4 ? 'catch' : 'secured';
    return p;
  }

  const e3 = [0, 0, 0];
  function enginePos(t, out) {
    core(t, e3);
    return out.set(e3[0] + Math.cos(e3[2]) * C.SHIP.engineY, e3[1] + Math.sin(e3[2]) * C.SHIP.engineY, 0);
  }
  function exhaustDir(t, out) {
    core(t, e3);
    const tt = clamp(t, 0, T.END);
    const g = tt < E[5] ? 0 : gimbalTrack(tt);
    const th = e3[2] - Math.PI / 2 + g;
    return out.set(Math.sin(th), -Math.cos(th), 0);
  }
  function posAt(t, out) { core(t, e3); return out.set(e3[0], e3[1], 0); }

  return {
    sample, newPose, enginePos, exhaustDir, posAt,
    duration: T.END,
    exposureTimes,                      // 15 timeline times, one per photographed pose
    engineOn: ENGINE_ON, engineOff: ENGINE_OFF,
    exposureCount: N_EXPOSURES,
    phases: [
      { id: 'descent', t: 0 },
      { id: 'ignition', t: T.IGNITE },
      { id: 'flip', t: T.FLIP },
      { id: 'landing', t: E[10] },
      { id: 'catch', t: T.CATCH },
      { id: 'secured', t: T.CATCH + 1.4 },
    ],
  };
}
