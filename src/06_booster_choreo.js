// ─────────────────────────────────────────────────────────────────────────────
// 06_booster_choreo.js — chapter 3: where the booster is, and how it is posed,
// at every moment of its 37 seconds.
//
// Animation, not simulation, like 05_choreo.js. The sink-rate curve and the
// sideways path are authored by hand. The lean is then read off that path (a
// vehicle held up by its engines leans the way it is being pushed), so that the
// picture hangs together; no guidance or vehicle model is solved.
//
// The booster comes in from the sea (+X), the open end of tower B's arms. The path is worked out as if that tower
// stood at the origin (as tower A does) and shifted to it on the way out.
// ─────────────────────────────────────────────────────────────────────────────

function createBoosterChoreo(ctx) {
  const B = C.BOOSTER, T = B.T, PIN = B.catchPinY, G0 = 9.81;
  const BX = C.TOWER_B.x, BZ = C.TOWER_B.z;
  const XC = C.CATCH.x, YC = C.TOWER_B.armTopY - PIN;           // body centre once it hangs on the arms

  // piecewise-smooth keyed scalar: pairs [t, value]
  const keyed = (pairs) => (t) => {
    if (t <= pairs[0][0]) return pairs[0][1];
    for (let i = 1; i < pairs.length; i++) {
      if (t <= pairs[i][0]) return lerp(pairs[i - 1][1], pairs[i][1], smooth01(invLerp(pairs[i - 1][0], pairs[i][0], t)));
    }
    return pairs[pairs.length - 1][1];
  };

  // ── path, tabulated once at 200 steps a second ──
  const RATE = 200, N = Math.round(T.CATCH * RATE);
  // deceleration (m/s²) by stage; scaled below so that the sink rate runs from V0 to V_TOUCH exactly
  const V0 = 230, V_TOUCH = 0.5;
  const brake = keyed([[0, 0.4], [4.9, 1.2], [6.6, 33], [10.4, 31], [13.2, 8], [15.6, 2.0], [22.5, 0.9], [28.2, 0.8], [T.CATCH, 0.4]]);
  const yTab = new Float64Array(N + 1), vTab = new Float64Array(N + 1);
  {
    let sum = 0;
    for (let i = 0; i < N; i++) sum += brake((i + 0.5) / RATE) / RATE;
    const k = (V0 - V_TOUCH) / sum;
    vTab[0] = V0;
    for (let i = 0; i < N; i++) vTab[i + 1] = vTab[i] - k * brake((i + 0.5) / RATE) / RATE;
    yTab[N] = YC;
    for (let i = N; i > 0; i--) yTab[i - 1] = yTab[i] + 0.5 * (vTab[i] + vTab[i - 1]) / RATE;
  }
  // sideways: a long glide that levels off beside the tower, then the slide in between the arms
  const SIDE_END = 15.0, SLIDE0 = 11.0, SLIDE1 = 26.6;
  const quintic = (u) => { u = clamp01(u); return u * u * u * (u * (6 * u - 15) + 10); };
  const xAt = (t) => XC + 230 * Math.pow(1 - clamp01(t / SIDE_END), 3) + 58 * (1 - quintic((t - SLIDE0) / (SLIDE1 - SLIDE0)));

  // lean from the path's own acceleration, blended from the unpowered glide, then smoothed
  const aTab = new Float64Array(N + 1);
  {
    const h = 1 / RATE;
    for (let i = 0; i <= N; i++) {
      const t = i / RATE;
      const ax = (xAt(t + h) - 2 * xAt(t) + xAt(t - h)) / (h * h) * (t > h ? 1 : 0);
      const ay = (vTab[Math.max(0, i - 1)] - vTab[Math.min(N, i + 1)]) / (2 * h);
      const held = Math.atan2(ax, ay + G0);                     // lean away from vertical, toward +X
      const glide = 6.5 * DEG;
      aTab[i] = Math.PI / 2 - lerp(glide, held, smoothstep(T.IGNITE, T.IGNITE + 1.8, t)) * (1 - smoothstep(T.CATCH - 1.8, T.CATCH - 0.3, t));
    }
    const tmp = new Float64Array(N + 1), W = Math.round(0.22 * RATE);
    for (let pass = 0; pass < 3; pass++) {                      // three box blurs, close to a Gaussian
      for (let i = 0; i <= N; i++) { let s = 0; for (let j = -W; j <= W; j++) s += aTab[clamp(i + j, 0, N)]; tmp[i] = s / (2 * W + 1); }
      aTab.set(tmp);
    }
  }
  const look = (tab, t) => { const f = clamp(t * RATE, 0, N), i = Math.min(N - 1, Math.floor(f)); return tab[i] + (tab[i + 1] - tab[i]) * (f - i); };

  // body centre (x, y) and nose angle (radians from +X) at time t
  function core(t, out) {
    t = clamp(t, 0, T.END);
    if (t <= T.CATCH) {
      const w = 1 - smoothstep(T.IGNITE - 0.5, T.IGNITE + 1.5, t);
      out[0] = xAt(t); out[1] = look(yTab, t);
      out[2] = look(aTab, t) + w * (0.7 * Math.sin(1.7 * t + 0.6) + 0.25 * Math.sin(4.3 * t)) * DEG;
    } else {
      const tau = t - T.CATCH;                                  // hanging from the catch points: all but still, as on the broadcast
      const sway = 0.04 * DEG * Math.exp(-0.34 * tau) * Math.sin(1.5 * tau);
      out[0] = XC + PIN * Math.sin(sway); out[1] = YC + PIN - PIN * Math.cos(sway); out[2] = Math.PI / 2 + sway;
    }
    return out;
  }

  // ── engines ──
  const centreLevel = keyed([[T.IGNITE, 0.85], [T.DOWN - 0.6, 0.9], [T.DOWN + 0.6, 0.72], [18, 0.60], [27, 0.55], [T.CATCH, 0.42]]);
  // Which engines burn follows the broadcast's engine display and SpaceX's photo of the approach: thirteen light, one of
  // the centre three drops out after a few seconds, then two centre and three middle engines carry the booster in; the
  // last second hangs on two and one. The ring of ten is lit three at a time.
  const LOST = 0, KEEP = [0, 3, 7], LAST = 3;
  const CENTRE_ON = [0, 1, 2].map((i) => T.IGNITE + i * T.ENGINE_STAGGER);
  const MID_ON = Array.from({ length: 10 }, (_, i) => T.IGNITE + (3 + Math.floor(i / 3)) * T.ENGINE_STAGGER);
  const MID_OFF = MID_ON.map((_, i) => i === LAST ? T.CUTOFF : KEEP.includes(i) ? T.PAIR_OFF : T.DOWN + 0.03 * i);
  const CENTRE_OFF = [0, 1, 2].map((i) => i === LOST ? T.ENGINE_OUT : T.CUTOFF);
  const burn = (t, on, off) => smoothstep(on, on + 0.4, t) * (1 - smoothstep(off - 0.3, off, t));
  const flare = (t, on) => { const s = (t - on) / T.STARTUP_DUR; return s > 0 && s < 1 ? s : 0; };

  const c3 = [0, 0, 0], cA = [0, 0, 0], cB = [0, 0, 0];
  const AX_Z = new THREE.Vector3(0, 0, 1);

  function newPose() {
    return {
      t: 0, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), angle: 0,
      vel: new THREE.Vector3(), speed: 0, altitude: 0, angRate: 0, roll: 0,
      throttle: [0, 0, 0], startup: [0, 0, 0],                  // the three centre engines
      mid: new Array(10).fill(0), midStartup: new Array(10).fill(0), outer: 0,    // the ring of ten; the outer twenty stay off
      lit: 0, gimbal: 0, fins: [0, 0, 0], arms: 0, caught: 0, vent: 0, phase: 'glide',
    };
  }

  function gimbalAt(t) {                                        // the nozzles lead every change of lean
    if (t < T.IGNITE || t > T.CUTOFF) return 0;
    const h = 0.12;
    const acc = (look(aTab, t + h) - 2 * look(aTab, t) + look(aTab, t - h)) / (h * h);
    return clamp(-1.1 * acc, -0.12, 0.12) * smoothstep(T.IGNITE, T.IGNITE + 0.6, t) * (1 - smoothstep(T.CATCH - 0.6, T.CATCH, t));
  }

  function sample(t, out) {
    const p = out || newPose();
    t = clamp(t, 0, T.END);
    p.t = t;
    core(t, c3);
    p.pos.set(c3[0] + BX, c3[1], BZ);
    p.angle = c3[2];
    p.quat.setFromAxisAngle(AX_Z, c3[2] - Math.PI / 2);

    const h = 0.03, ta = Math.max(0, t - h), tb = Math.min(T.END, t + h);
    core(ta, cA); core(tb, cB);
    p.vel.set((cB[0] - cA[0]) / (tb - ta), (cB[1] - cA[1]) / (tb - ta), 0);
    p.angRate = (cB[2] - cA[2]) / (tb - ta);
    p.speed = p.vel.length();
    p.altitude = Math.max(0, c3[1] + B.engineY * Math.sin(c3[2]));

    const level = centreLevel(t);
    p.lit = 0;
    for (let i = 0; i < 3; i++) {
      p.throttle[i] = level * burn(t, CENTRE_ON[i], CENTRE_OFF[i]);
      p.startup[i] = flare(t, CENTRE_ON[i]);
      if (p.throttle[i] > 0.005) p.lit++;
    }
    for (let i = 0; i < 10; i++) {
      p.mid[i] = (KEEP.includes(i) ? lerp(0.88, level, smoothstep(T.DOWN - 0.6, T.DOWN + 0.6, t)) : 0.88) * burn(t, MID_ON[i], MID_OFF[i]);
      p.midStartup[i] = flare(t, MID_ON[i]);
      if (p.mid[i] > 0.005) p.lit++;
    }
    p.gimbal = gimbalAt(t);

    // grid fins: working hard in the fast fall, stilled well before the arms close under them
    const busy = 1 - smoothstep(14, 22, t);
    p.fins[0] = busy * (6 * Math.sin(1.7 * t + 0.4) + 4 * Math.sin(3.9 * t + 1.0) - 5) * DEG;
    p.fins[1] = busy * (6 * Math.sin(1.7 * t + 0.9) + 4 * Math.sin(3.6 * t + 2.2) + 5) * DEG;
    p.fins[2] = busy * (4 * Math.sin(2.3 * t + 2.0) + 2 * Math.sin(5.2 * t)) * DEG;

    p.arms = smoothstep(T.CATCH - 3.0, T.CATCH - 0.2, t);
    p.caught = smoothstep(T.CATCH - 0.05, T.CATCH + 0.1, t);
    p.vent = smoothstep(T.CATCH + 0.9, T.CATCH + 2.4, t);
    p.phase = t < T.IGNITE ? 'glide' : t < T.DOWN ? 'brake' : t < T.CATCH ? 'approach' : t < T.CATCH + 1.4 ? 'touch' : 'held';
    return p;
  }

  const e3 = [0, 0, 0];
  function enginePos(t, out) {
    core(t, e3);
    return out.set(BX + e3[0] + Math.cos(e3[2]) * B.engineY, e3[1] + Math.sin(e3[2]) * B.engineY, BZ);
  }
  function exhaustDir(t, out) {
    core(t, e3);
    const th = e3[2] - Math.PI / 2 + gimbalAt(t);
    return out.set(Math.sin(th), -Math.cos(th), 0);
  }

  return {
    sample, newPose, enginePos, exhaustDir,
    duration: T.END, exposureTimes: [], exposureCount: 0,
    phases: [
      { id: 'glide', t: 0 },
      { id: 'brake', t: T.IGNITE },
      { id: 'approach', t: T.DOWN },
      { id: 'touch', t: T.CATCH },
      { id: 'held', t: T.CATCH + 1.4 },
    ],
  };
}
