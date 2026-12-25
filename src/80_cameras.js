// ─────────────────────────────────────────────────────────────────────────────
// 80_cameras.js — camera rigs and the edit.
//
// Every rig is a pure function of timeline time, so cuts, scrubbing and pausing
// all behave. "auto" is the edited film: it cuts between the rigs on a fixed
// shot list and ends on the photographer's framing.
// ─────────────────────────────────────────────────────────────────────────────

// opts (optional) replaces the ship's set-ups with another vehicle's: rigs(kit), shots, near. See 82_booster_cameras.js.
function createCameras(ctx, choreo, opts) {
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 2, 90000);
  const P = C.PHOTO_CAM;
  const CATCH = new THREE.Vector3(C.CATCH.x, C.CATCH.y, C.CATCH.z);

  const pose = choreo.newPose();          // vehicle now
  const lagPose = choreo.newPose();       // vehicle a moment ago (operator lag)
  const pos = new THREE.Vector3(), tgt = new THREE.Vector3(), up = new THREE.Vector3();
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
  const q1 = new THREE.Quaternion();
  const m4 = new THREE.Matrix4();

  // Every camera is steady: locked off, or panning and moving smoothly. None of the published footage shakes, so nothing here does.

  // keyed scalar (piecewise smooth) helper: pairs [t, value]
  function keyed(pairs, t) {
    if (t <= pairs[0][0]) return pairs[0][1];
    for (let i = 1; i < pairs.length; i++) {
      if (t <= pairs[i][0]) {
        const a = pairs[i - 1], b = pairs[i];
        return lerp(a[1], b[1], smooth01((t - a[0]) / (b[0] - a[0])));
      }
    }
    return pairs[pairs.length - 1][1];
  }

  // Each rig fills pos / tgt / up and returns the vertical field of view (degrees,
  // meant for a 16:9 frame) — except "photo", which sets the camera directly.
  const rigs = opts ? opts.rigs({ choreo, pose, lagPose, pos, tgt, up, v1, v2, keyed }) : {
    // Long lens on a tripod, following the vehicle the way a tracking operator would.
    track(t) {
      pos.set(-250, 3.2, 1420);
      choreo.sample(Math.max(0, t - 0.14), lagPose);
      tgt.copy(lagPose.pos);
      tgt.y -= keyed([[0, 0], [12, 0], [20, 22], [27, 30], [40, 34]], t);
      up.set(0, 1, 0);
      return keyed([[0, 6.4], [9.5, 6.4], [12.5, 8.6], [18, 10], [24, 12], [28, 13.5], [40, 13.5]], t);
    },

    // High, distant aerial: the whole site, the marsh and the shore.
    drone(t) {
      const a = (-41 + 0.42 * t) * DEG;
      pos.set(-1560 * Math.cos(a) + 60, 330 + 3 * t, 1560 * Math.sin(-a) + 420 - 6 * t);
      const y = clamp(0.42 * pose.pos.y + 95, 140, 620);
      tgt.set(lerp(70, pose.pos.x, 0.3), y, -70);
      up.set(0, 1, 0);
      return keyed([[0, 44], [10, 40], [16, 33], [24, 27], [40, 24]], t);
    },

    // Closer aerial that circles the tower.
    orbit(t) {
      const a = (-58 + 2.1 * (t - 20)) * DEG;                     // measured from +Z toward +X
      const r = keyed([[0, 420], [18, 360], [26, 235], [32, 210], [40, 250]], t);
      const h = keyed([[0, 120], [18, 150], [26, 168], [40, 178]], t);
      pos.set(CATCH.x + r * Math.sin(a), h, CATCH.z + r * Math.cos(a));
      choreo.sample(Math.max(0, t - 0.1), lagPose);
      const near = smoothstep(420, 170, lagPose.pos.y);             // settle on the tower as the vehicle arrives
      tgt.copy(lagPose.pos);
      tgt.y = lerp(tgt.y, C.CATCH.y - 8, near);
      tgt.x = lerp(tgt.x, 14, near * 0.8);
      up.set(0, 1, 0);
      return keyed([[0, 30], [18, 30], [24, 34], [27, 30], [33, 27], [40, 30]], t);
    },

    // Fixed to the vehicle, out on the leeward side by the nose, looking down the hull.
    onboard(t) {
      v1.set(-6.6, C.SHIP.length / 2 - 5.5, 0.0).applyQuaternion(pose.quat);
      pos.copy(pose.pos).add(v1);
      v2.set(-1.2, -30, 0.0).applyQuaternion(pose.quat);
      tgt.copy(pose.pos).add(v2);
      up.set(-1, 0.12, 0).applyQuaternion(pose.quat).normalize();
      return 72;
    },

    // On the tower's top deck, watching it come in.
    tower(t) {
      pos.set(3.5, C.TOWER_A.height + 9.5, 10.5);
      choreo.sample(Math.max(0, t - 0.08), lagPose);
      tgt.copy(lagPose.pos);
      tgt.y += keyed([[0, 0], [22, 0], [27, 6]], t);
      up.set(0, 1, 0);
      return keyed([[0, 34], [16, 34], [22, 44], [26, 58], [40, 58]], t);
    },

    // Low on the tower, between the arms, looking up along the hull as it comes down.
    arms(t) {
      pos.set(9.5, 84, 13.5);
      choreo.sample(Math.max(0, t - 0.08), lagPose);
      tgt.copy(lagPose.pos); tgt.y -= 12 * smoothstep(320, 130, lagPose.pos.y);
      up.set(0, 1, 0);
      return keyed([[0, 36], [16, 40], [23, 62], [40, 74]], t);
    },

    // Ground level by the pad, looking up.
    pad(t) {
      pos.set(118, 2.4, 96);
      choreo.sample(Math.max(0, t - 0.1), lagPose);
      tgt.copy(lagPose.pos);
      tgt.y = lerp(tgt.y, tgt.y - 14, smoothstep(300, 120, lagPose.pos.y));
      up.set(0, 1, 0);
      return keyed([[0, 22], [14, 24], [22, 36], [27, 46], [40, 46]], t);
    },
  };

  // Near planes: far-looking rigs keep theirs distant so thin, far-off detail
  // (slabs lying on the ground, lattice members) holds its depth precision.
  const NEAR = opts ? opts.near : { photo: 15, track: 40, drone: 20, orbit: 5, onboard: 0.4, tower: 1, arms: 0.5, pad: 0.5 };

  const SPACE = !!(opts && opts.space);                   // far above the site: no ground, no photographer

  // Viewer-controlled orbit around the vehicle.
  const free = { yaw: -0.55, pitch: 0.12, dist: 210, fov: 38 };

  // The edit. [start time, rig]
  const SHOTS = opts ? opts.shots : [
    [0.0, 'track'],
    [6.1, 'onboard'],
    [10.5, 'track'],
    [15.6, 'drone'],
    [19.4, 'orbit'],
    [22.4, 'arms'],
    [25.0, 'tower'],
    [28.6, 'onboard'],
    [32.4, 'orbit'],
    [37.0, 'photo'],
  ];
  function shotAt(t) {
    let name = SHOTS[0][1];
    for (let i = 0; i < SHOTS.length; i++) { if (t >= SHOTS[i][0]) name = SHOTS[i][1]; else break; }
    return name;
  }

  // Vertical field of view that keeps a sensible width on narrow screens.
  function fitFov(fovDeg, aspect) {
    const REF = 16 / 9;
    if (aspect >= REF) return fovDeg;
    const k = Math.sqrt(REF / aspect);
    return 2 * Math.atan(Math.tan(fovDeg * DEG / 2) * k) / DEG;
  }

  // name: 'auto' | 'photo' | 'track' | 'drone' | 'orbit' | 'onboard' | 'tower' | 'pad' | 'arms' | 'free'
  // Returns the name of the rig actually used.
  function update(name, t, aspect) {
    choreo.sample(t, pose);
    const rig = name === 'auto' ? shotAt(t) : name;
    camera.aspect = aspect;

    if (rig === 'photo' && !SPACE) {
      // The photographer's tripod: the frame the reference picture was taken with.
      camera.position.set(P.x, P.y, P.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(P.pitchDeg * DEG, 0, 0);
      const hHalf = Math.atan(Math.tan(P.vfovDeg * DEG / 2) * P.aspect);        // half-width of the photo's view
      camera.fov = aspect >= P.aspect ? P.vfovDeg : 2 * Math.atan(Math.tan(hHalf) / aspect) / DEG;
      camera.near = NEAR.photo; camera.far = 90000;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      return rig;
    }

    let fov;
    if (rig === 'free') {
      const cp = Math.cos(free.pitch);
      tgt.copy(pose.pos);
      pos.set(tgt.x + free.dist * cp * Math.sin(free.yaw), tgt.y + free.dist * Math.sin(free.pitch), tgt.z + free.dist * cp * Math.cos(free.yaw));
      if (pos.y < 1.5 && !SPACE) pos.y = 1.5;
      up.set(0, 1, 0);
      fov = free.fov;
    } else {
      fov = (rigs[rig] || rigs.track)(t);
    }
    camera.position.copy(pos);
    m4.lookAt(pos, tgt, up);
    camera.quaternion.setFromRotationMatrix(m4);
    camera.fov = fitFov(fov, aspect);
    camera.near = rig === 'free' ? clamp(free.dist * 0.02, 0.5, 20) : (NEAR[rig] || 2);
    camera.far = 90000;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    return rig;
  }

  // Start the free camera from wherever the current rig is, so taking over
  // by dragging does not jump.
  function adoptFree(aspect) {
    v1.copy(camera.position).sub(pose.pos);
    const d = v1.length() || 1;
    free.dist = clamp(d, 25, 4000);
    free.yaw = Math.atan2(v1.x, v1.z);
    free.pitch = Math.asin(clamp(v1.y / d, -0.34, 0.99));
    const REF = 16 / 9, k = aspect >= REF ? 1 : Math.sqrt(REF / aspect);
    free.fov = clamp(2 * Math.atan(Math.tan(camera.fov * DEG / 2) / k) / DEG, 14, 62);
  }

  return {
    camera, update, shotAt, free, pose, adoptFree,
    shots: SHOTS,
    list: [
      { id: 'auto', label: '연출 컷', hint: '편집된 영상' },
      { id: 'photo', label: '사진 구도', hint: '원본 사진의 자리' },
      { id: 'track', label: '망원 추적', hint: '지상 망원 카메라' },
      { id: 'drone', label: '원경 드론', hint: '발사장 전경' },
      { id: 'orbit', label: '근접 드론', hint: '타워 주위를 선회' },
      { id: 'onboard', label: '기체 카메라', hint: '기수에서 내려다봄' },
      { id: 'tower', label: '타워 위', hint: '타워 꼭대기' },
      { id: 'pad', label: '지상 근접', hint: '패드 옆에서 올려다봄' },
      { id: 'arms', label: '팔 사이', hint: '타워의 두 팔 곁에서' },
      { id: 'free', label: '자유 시점', hint: '끌어서 돌리기' },
    ],
  };
}
