// ─────────────────────────────────────────────────────────────────────────────
// 84_flight_cameras.js — rigs and edits for chapters 1 (launch), 2 (staging) and
// 4 (orbit to re-entry), for createCameras() in 80_cameras.js. Same rig names.
// ─────────────────────────────────────────────────────────────────────────────

const LAUNCH_CAMERAS = {
  near: { photo: 15, track: 40, drone: 20, orbit: 5, onboard: 0.4, tower: 1, arms: 0.5, pad: 0.5 },
  shots: [[0.0, 'orbit'], [2.4, 'onboard'], [4.4, 'arms'], [6.6, 'pad'], [10.2, 'tower'], [14.6, 'onboard'], [20.6, 'track'], [28.0, 'drone']],
  rigs(k) {
    const { choreo, pose, lagPose, pos, tgt, up, v1, v2, keyed } = k;
    const T = C.FLIGHT.LAUNCH;
    const lag = (t, s) => choreo.sample(Math.max(0, t - s), lagPose).pos;
    const MID = 26;                                        // the stack's middle above the booster's
    return {
      track(t) {
        pos.set(-420, 3.2, 1900);
        tgt.copy(lag(t, 0.12)); tgt.y += MID - keyed([[0, 0], [10, 20], [20, 60]], t);
        up.set(0, 1, 0);
        return keyed([[0, 7], [10, 8], [18, 11], [T.END, 7]], t);
      },
      drone(t) {
        const a = (-38 + 0.4 * t) * DEG;
        pos.set(-1500 * Math.cos(a), 300 + 4 * t, 1500 * Math.sin(-a) + 420);
        const p = lag(t, 0.1); tgt.set(lerp(60, p.x, 0.9), Math.max(110, 0.94 * p.y), -20); up.set(0, 1, 0);
        return keyed([[0, 24], [14, 30], [24, 40], [T.END, 17]], t);
      },
      orbit(t) {
        const a = (40 - 2.2 * t) * DEG, r = keyed([[0, 300], [6, 270], [12, 330]], t);
        pos.set(C.MOUNT.x + r * Math.sin(a), keyed([[0, 70], [6, 95], [14, 150]], t), r * Math.cos(a));
        tgt.copy(lag(t, 0.1)); tgt.y += keyed([[0, MID], [10, 4]], t); up.set(0, 1, 0);
        return keyed([[0, 34], [6, 38], [12, 44]], t);
      },
      onboard(t) {
        v1.set(8.5, 30, 9.5).applyQuaternion(pose.quat); pos.copy(pose.pos).add(v1);
        v2.set(1.5, -36, 1.0).applyQuaternion(pose.quat); tgt.copy(pose.pos).add(v2);
        up.set(1, 0.12, 0.6).applyQuaternion(pose.quat).normalize();
        return 66;
      },
      tower(t) {
        pos.set(-4, C.TOWER_A.height + 11, 22); tgt.copy(lag(t, 0.08)); tgt.y += keyed([[0, 40], [9, 20], [14, -20]], t);
        up.set(0, 1, 0);
        return keyed([[0, 62], [12, 62], [18, 40]], t);
      },
      arms(t) {                                            // by the arms, looking down past the ship at the engines lighting
        pos.set(4.5, 104, 15.5); tgt.set(C.MOUNT.x + 2, keyed([[0, 34], [T.LIFTOFF, 30], [9, 70], [12, 190]], t), 0); up.set(0, 1, 0);
        return keyed([[0, 58], [T.LIFTOFF, 62], [14, 70]], t);
      },
      pad(t) {
        pos.set(300, 2.4, 250); tgt.copy(lag(t, 0.1)); tgt.y += keyed([[0, -6], [T.LIFTOFF, 6], [14, 0]], t);
        up.set(0, 1, 0);
        return keyed([[0, 17], [T.LIFTOFF, 21], [14, 26]], t);
      },
    };
  },
};

const STAGING_CAMERAS = {
  space: true,
  near: { track: 2, drone: 5, orbit: 1, onboard: 0.4, tower: 0.5, pad: 1 },
  shots: [[0.0, 'track'], [5.4, 'pad'], [8.4, 'orbit'], [11.6, 'tower'], [15.0, 'drone'], [22.0, 'track'], [27.0, 'onboard']],
  rigs(k) {
    const { choreo, pose, lagPose, pos, tgt, up, v1, keyed } = k;
    const S = C.FLIGHT.STAGING;
    const joint = (out) => out.copy(pose.pos).lerp(pose.ship.pos, 0.58);
    return {
      // beside the booster
      track(t) {
        tgt.copy(pose.pos).lerp(pose.ship.pos, t < S.SEP ? 0.4 : 0.4 * (1 - smoothstep(S.SEP, S.SEP + 4, t)));
        pos.set(tgt.x - 60 + 3 * t, tgt.y + 26, 215); up.set(0, 1, 0);
        return keyed([[0, 36], [8, 34], [22, 36], [S.END, 30]], t);
      },
      // back along the path, both stages in the frame as they draw apart
      drone(t) {
        const mid = v1.copy(pose.pos).lerp(pose.ship.pos, 0.5), gap = pose.pos.distanceTo(pose.ship.pos);
        pos.set(mid.x - 0.35 * gap - 40, mid.y + 0.24 * gap + 40, 0.75 * gap + 190); tgt.copy(mid); up.set(0, 1, 0);
        return 46;
      },
      // on the joint
      orbit(t) {
        const a = (16 + 5 * (t - S.IGNITE)) * DEG; joint(tgt);
        pos.set(tgt.x + 95 * Math.sin(a), tgt.y + 14, 95 * Math.cos(a)); up.set(0, 1, 0);
        return keyed([[0, 40], [S.SEP, 38], [S.SEP + 4, 52]], t);
      },
      // under the booster's fin, looking down the hull
      onboard(t) {
        pos.set(9.5, 33, 8.5).applyQuaternion(pose.quat).add(pose.pos); tgt.set(1.5, -36, 1).applyQuaternion(pose.quat).add(pose.pos);
        up.set(1, 0.1, 0.6).applyQuaternion(pose.quat).normalize();
        return 64;
      },
      // over the booster's shoulder, the ship leaving
      tower(t) {
        pos.set(-105, 78, 95).add(pose.pos); tgt.copy(pose.pos).lerp(pose.ship.pos, t < S.SEP ? 0.5 : keyed([[S.SEP, 0.5], [S.SEP + 4, 0.35], [S.SEP + 8, 0.2]], t));
        up.set(0, 1, 0); return keyed([[0, 50], [S.SEP + 3, 50], [S.SEP + 7, 56]], t);
      },
      // behind the engines
      pad(t) {
        pos.set(-52, -92, 48).applyQuaternion(pose.quat).add(pose.pos); tgt.set(0, 14, 0).applyQuaternion(pose.quat).add(pose.pos); up.set(0, 1, 0);
        return 46;
      },
    };
  },
};

const ENTRY_CAMERAS = {
  space: true,
  near: { track: 2, drone: 5, orbit: 1, onboard: 0.4, tower: 0.5, pad: 1 },
  shots: [[0.0, 'pad'], [4.2, 'track'], [8.0, 'tower'], [12.4, 'orbit'], [16.0, 'track'], [23.0, 'drone'], [27.0, 'orbit'], [31.0, 'onboard'], [34.4, 'track']],
  rigs(k) {
    const { pose, pos, tgt, up, keyed } = k;
    return {
      track(t) { pos.set(38 + 0.8 * t, 16, 108); tgt.set(-4, 0, 0); up.set(0, 1, 0); return keyed([[0, 34], [23, 34], [38, 44]], t); },
      drone(t) { pos.set(-150 + 2 * t, 62, 175); tgt.set(-26, 0, 0); up.set(0, 1, 0); return 40; },
      orbit(t) { const a = (52 - 3 * (t % 14)) * DEG; pos.set(84 * Math.sin(a), 30, 84 * Math.cos(a)); tgt.set(0, 2, 0); up.set(0, 1, 0); return 42; },
      onboard(t) {                                         // on the lee side by the nose, looking aft
        pos.set(-10.5, 25, 5.5).applyQuaternion(pose.quat); tgt.set(-1.5, -24, 0).applyQuaternion(pose.quat);
        up.set(-1, 0.1, 0.2).applyQuaternion(pose.quat).normalize(); return 62;
      },
      tower(t) { pos.set(46, 44, 30); tgt.set(6, 12, 0); up.set(0, 1, 0); return 52; },
      pad(t) { pos.set(-84, 26, 52 - t); tgt.set(4, 1, 0); up.set(0, 1, 0); return 46; },
    };
  },
};
