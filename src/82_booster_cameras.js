// ─────────────────────────────────────────────────────────────────────────────
// 82_booster_cameras.js — chapter 3's camera rigs and edit, for createCameras()
// in 80_cameras.js. The rigs keep the ship chapter's names, so the camera
// buttons mean the same thing in both chapters.
// ─────────────────────────────────────────────────────────────────────────────

const BOOSTER_CAMERAS = {
  near: { photo: 15, track: 40, drone: 20, orbit: 5, onboard: 0.4, tower: 1, arms: 0.5, pad: 0.5 },

  shots: [
    [0.0, 'track'],
    [2.6, 'onboard'],
    [4.7, 'track'],
    [8.8, 'onboard'],
    [12.4, 'drone'],
    [16.0, 'orbit'],
    [20.6, 'arms'],
    [24.4, 'onboard'],
    [27.4, 'tower'],
    [32.0, 'orbit'],
  ],

  rigs(k) {
    const { choreo, pose, lagPose, pos, tgt, up, v1, v2, keyed } = k;
    const B = C.BOOSTER, T = B.T, BX = C.TOWER_B.x, BZ = C.TOWER_B.z;      // set-ups are given from tower B's foot
    return {
      // long lens, inland
      track: (t) => {
        pos.set(BX - 420, 3.2, BZ + 1500);
        choreo.sample(Math.max(0, t - 0.10), lagPose);
        tgt.copy(lagPose.pos);
        tgt.y -= keyed([[0, 0], [5, 14], [8, 24], [30, 20]], t);
        up.set(0, 1, 0);
        return keyed([[0, 5.6], [4.7, 6.2], [8, 9.5], [30, 11]], t);
      },

      // the whole site from high up, sea behind
      drone: (t) => {
        const a = (-36 + 0.5 * t) * DEG;
        pos.set(BX - 1240 * Math.cos(a) + 60, 250 + 2 * t, BZ + 1240 * Math.sin(-a) + 380 - 5 * t);
        tgt.set(lerp(BX + 60, pose.pos.x, 0.4), clamp(0.62 * pose.pos.y + 30, 95, 700), BZ - 30);
        up.set(0, 1, 0);
        return keyed([[0, 46], [9.6, 32], [15, 19], [30, 17], [37, 22]], t);
      },

      // circling the tower
      orbit: (t) => {
        const a = (18 + 1.7 * (t - 14)) * DEG;             // from +Z toward +X, the tower staying clear on the left
        const r = keyed([[0, 420], [14, 330], [27, 265], [31, 205], [37, 235]], t);
        pos.set(BX + C.CATCH.x + r * Math.sin(a), keyed([[0, 130], [14, 150], [28, 150], [37, 168]], t), BZ + r * Math.cos(a));
        choreo.sample(Math.max(0, t - 0.1), lagPose);
        const near = smoothstep(420, 150, lagPose.pos.y);
        tgt.copy(lagPose.pos);
        tgt.x = lerp(tgt.x, 0.5 * (tgt.x + BX + 12), near);
        tgt.y -= 10 * near;
        up.set(0, 1, 0);
        return keyed([[0, 34], [14, 36], [24, 34], [30, 31], [37, 33]], t);
      },

      // under a grid fin, looking down the hull at the ground coming up
      onboard: (t) => {
        v1.set(-6.4, B.finY + 5.5, 5.2).applyQuaternion(pose.quat);
        pos.copy(pose.pos).add(v1);
        v2.set(-1.0, -44, 0.8).applyQuaternion(pose.quat);
        tgt.copy(pose.pos).add(v2);
        up.set(-1, 0.12, 0.5).applyQuaternion(pose.quat).normalize();
        return 74;
      },

      // on the tower's top deck
      tower: (t) => {
        pos.set(BX + 3.5, C.TOWER_B.height + 9.5, BZ + 10.5);
        choreo.sample(Math.max(0, t - 0.08), lagPose);
        tgt.copy(lagPose.pos);
        tgt.y += keyed([[0, 0], [16, 0], [27, 16]], t);
        up.set(0, 1, 0);
        return keyed([[0, 34], [11, 38], [22, 60], [37, 64]], t);
      },

      // low on the tower, between the arms, looking up at the engines coming down
      arms: (t) => {
        pos.set(BX + 9.5, 78, BZ + 13.5);
        choreo.sample(Math.max(0, t - 0.08), lagPose);
        tgt.copy(lagPose.pos); tgt.y -= 20 * smoothstep(320, 120, lagPose.pos.y);
        up.set(0, 1, 0);
        return keyed([[0, 30], [16, 40], [24, 66], [37, 74]], t);
      },

      // at the edge of the pad, looking up into the engines
      pad: (t) => {
        pos.set(BX + 128, 2.4, BZ + 92);
        choreo.sample(Math.max(0, t - 0.1), lagPose);
        tgt.copy(lagPose.pos);
        tgt.y -= 6 * smoothstep(300, 120, lagPose.pos.y);
        up.set(0, 1, 0);
        return keyed([[0, 16], [8, 24], [16, 44], [37, 46]], t);
      },
    };
  },
};
