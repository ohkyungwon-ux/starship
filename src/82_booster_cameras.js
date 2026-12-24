// ─────────────────────────────────────────────────────────────────────────────
// 82_booster_cameras.js — chapter 1's camera rigs and edit, for createCameras()
// in 80_cameras.js. The rigs keep the ship chapter's names, so the camera
// buttons mean the same thing in both chapters.
// ─────────────────────────────────────────────────────────────────────────────

const BOOSTER_CAMERAS = {
  near: { photo: 15, track: 40, drone: 20, orbit: 5, onboard: 0.4, tower: 1, pad: 0.5 },

  shots: [
    [0.0, 'track'],
    [2.6, 'onboard'],
    [4.7, 'track'],
    [9.0, 'drone'],
    [12.6, 'orbit'],
    [16.8, 'pad'],
    [19.6, 'tower'],
    [22.2, 'orbit'],
  ],

  rigs(k) {
    const { choreo, pose, lagPose, pos, tgt, up, v1, v2, wander, jitter, keyed } = k;
    const B = C.BOOSTER, T = B.T;
    const burn = () => pose.lit / 13;                      // how hard the engines shake a nearby camera
    const shaken = (near, amount, seed) => {
      const s = Math.min(amount, (0.25 + 0.75 * burn()) * (pose.lit ? 1 : 0) * near / Math.max(40, pos.distanceTo(pose.pos)));
      pos.x += s * jitter(k.t, seed); pos.y += Math.abs(s * jitter(k.t, seed + 1)); pos.z += s * jitter(k.t, seed + 2);
    };
    const rig = (fn) => (t) => { k.t = t; return fn(t); };

    return {
      // long lens, inland
      track: rig((t) => {
        pos.set(-420, 3.2, 1500);
        choreo.sample(Math.max(0, t - 0.10), lagPose);
        tgt.copy(lagPose.pos);
        const loose = keyed([[0, 9], [5, 7], [11, 5], [23, 2]], t);
        tgt.x += loose * wander(t, 1.0) + 0.5 * jitter(t, 2.0);
        tgt.y += loose * wander(t, 5.0) + 0.5 * jitter(t, 6.0) - keyed([[0, 0], [5, 14], [8, 24], [23, 20]], t);
        up.set(0, 1, 0);
        return keyed([[0, 5.6], [4.7, 6.2], [8, 9.5], [23, 11], [30, 11]], t);
      }),

      // the whole site from high up, sea behind
      drone: rig((t) => {
        const a = (-36 + 0.5 * t) * DEG;
        pos.set(-1240 * Math.cos(a) + 60, 250 + 2 * t, 1240 * Math.sin(-a) + 380 - 5 * t);
        tgt.set(lerp(60, pose.pos.x, 0.4), clamp(0.62 * pose.pos.y + 30, 95, 700), -30);
        up.set(0, 1, 0);
        return keyed([[0, 46], [9, 30], [14, 19], [23, 17], [30, 22]], t);
      }),

      // circling the tower
      orbit: rig((t) => {
        const a = (18 + 2.1 * (t - 12)) * DEG;             // from +Z toward +X, the tower staying clear on the left
        const r = keyed([[0, 420], [12, 330], [20, 265], [24, 215], [30, 240]], t);
        pos.set(C.CATCH.x + r * Math.sin(a), keyed([[0, 130], [12, 150], [22, 150], [30, 168]], t), r * Math.cos(a));
        choreo.sample(Math.max(0, t - 0.1), lagPose);
        const near = smoothstep(420, 150, lagPose.pos.y);
        tgt.copy(lagPose.pos);
        tgt.x = lerp(tgt.x, 0.5 * (tgt.x + 12), near);
        tgt.y -= 10 * near;
        up.set(0, 1, 0);
        return keyed([[0, 34], [12, 36], [18, 34], [23, 31], [30, 33]], t);
      }),

      // under a grid fin, looking down the hull at the ground coming up
      onboard: rig((t) => {
        v1.set(-6.4, B.catchPinY + 7.0, 5.2).applyQuaternion(pose.quat);
        pos.copy(pose.pos).add(v1);
        v2.set(-1.0, -44, 0.8).applyQuaternion(pose.quat);
        tgt.copy(pose.pos).add(v2);
        up.set(-1, 0.12, 0.5).applyQuaternion(pose.quat).normalize();
        const s = 0.02 + 0.07 * burn() + (t < T.IGNITE ? 0.03 : 0);
        pos.x += s * jitter(t, 11); pos.y += s * jitter(t, 12); pos.z += s * jitter(t, 13);
        return 74;
      }),

      // on the tower's top deck
      tower: rig((t) => {
        pos.set(3.5, C.TOWER_A.height + 9.5, 10.5);
        choreo.sample(Math.max(0, t - 0.08), lagPose);
        tgt.copy(lagPose.pos);
        tgt.y += keyed([[0, 0], [14, 0], [21, 16]], t);
        shaken(24, 0.4, 21);
        up.set(0, 1, 0);
        return keyed([[0, 34], [10, 38], [18, 60], [30, 64]], t);
      }),

      // at the edge of the pad, looking up into the engines
      pad: rig((t) => {
        pos.set(128, 2.4, 92);
        choreo.sample(Math.max(0, t - 0.1), lagPose);
        tgt.copy(lagPose.pos);
        tgt.y -= 6 * smoothstep(300, 120, lagPose.pos.y);
        shaken(34, 0.4, 31);
        up.set(0, 1, 0);
        return keyed([[0, 16], [8, 24], [14, 44], [30, 46]], t);
      }),
    };
  },
};
