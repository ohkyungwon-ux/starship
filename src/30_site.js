// ─────────────────────────────────────────────────────────────────────────────
// 30_site.js — the launch site: every static structure on the ground.
//
//   createSite(ctx) -> { group, setArms(closed01), update(state) }
//
// Catch tower A (at the origin) with its carriage and the two catch arms, the
// launch mount under the catch point, the concrete aprons, tower B with its
// arms parked low, the tank farm and plant between the pads, a crawler crane,
// floodlight poles and the red obstruction beacons.
//
// Everything is assembled from unit primitives. Each (primitive, material)
// pair becomes ONE InstancedMesh, so the whole site is about 30 draw calls.
// Tints are per-instance colours; the three shared materials differ only in
// surface type (painted steel, paint, matte mineral).
//
// Nothing here moves by itself: setArms() rotates the two arm groups, and
// update() blinks the beacons as a pure function of timeline time.
// ─────────────────────────────────────────────────────────────────────────────

function createSite(ctx) {
  const THREE = ctx.THREE;
  const C = ctx.C;
  const HQ = !(ctx.quality && ctx.quality.tier === 'low');
  const rnd = ctx.rng(0x51730);
  const PI = Math.PI, TAU = Math.PI * 2;

  // ── key dimensions (metres) ───────────────────────────────────────────────
  const TA = C.TOWER_A, TB = C.TOWER_B;
  const TOWER_H = TA.height, TOWER_W = TA.width, HALF = TOWER_W / 2;
  const COL_W = 1.3, COL_C = HALF - COL_W / 2;        // corner column size, and its centre line
  const BAYS = 20, BAY = TOWER_H / BAYS;              // 7.3 m bays
  const ARM_LEN = C.ARM.length, ARM_W = 1.6, ARM_D = 2.4;
  const ARM_Z = C.ARM.closedInnerZ + ARM_W / 2;       // hinge line |z| = 5.8: closed, the inner faces sit at |z| = 5.0
  const HINGE_X = 7.0;                                // hinge axis, tower-local x
  const OPEN_RAD = C.ARM.openDeg * PI / 180;
  const MOUNT_DX = C.MOUNT.x - TA.x, MOUNT_DZ = C.MOUNT.z - TA.z;   // a mount's centre relative to its tower
  const RING_RI = 5.0, RING_T = 4.4;                  // mount table: radius of the opening, thickness
  const DECK_R0 = C.MOUNT.radius - 0.3, DECK_R1 = C.MOUNT.radius + 4.3;   // service platform (annular sector)
  const DECK_A0 = 112 * PI / 180, DECK_A1 = 248 * PI / 180;               // ... on the tower side of the mount
  const SERVICE_Y = 85.2;                             // top of the service arm (kept below y = 90)
  const SHEAVE_X = 5.9, SHEAVE_R = 1.15, SHEAVE_Z = [-1.95, -1.0, 1.0, 1.95];
  const APRON_TOP = 0.15, APRON_TILE = 24;            // slab top; metres covered by one repeat of the concrete map
  const VT = { x0: 119, dx: 14.5, z: -104, h: [34, 36, 36, 30, 28, 32, 36] };   // the row of vertical tanks
  const BEACON_RADIANCE = 20, BEACON_R = 0.22, BEACON_MIN_PX = 0.9;

  // ── palette: linear albedo ────────────────────────────────────────────────
  const rgb = (r, g, b) => new THREE.Color().setRGB(r, g, b);
  const PAL = {
    steel: rgb(0.060, 0.062, 0.066),      // charcoal painted steel
    steelM: rgb(0.047, 0.048, 0.052),     // the same paint where the sky hardly reaches (inside the lattice, under the mount)
    steelD: rgb(0.036, 0.037, 0.040),     // core cladding, cables
    steelL: rgb(0.105, 0.108, 0.113),     // worn or machined steel: rails, sheaves, pipework
    galv: rgb(0.26, 0.27, 0.28),          // galvanised steel
    galvD: rgb(0.16, 0.165, 0.17),        // gratings, stairs
    white: rgb(0.78, 0.79, 0.80),
    offwhite: rgb(0.63, 0.63, 0.61),
    ltgrey: rgb(0.46, 0.47, 0.48),
    roof: rgb(0.33, 0.34, 0.355),
    door: rgb(0.24, 0.25, 0.265),
    conc: rgb(0.48, 0.47, 0.45),
    scorch: rgb(0.11, 0.105, 0.10),
    rail: rgb(0.58, 0.50, 0.37),          // landing rails: pale tan
    crane: rgb(0.55, 0.125, 0.045),
    craneD: rgb(0.075, 0.07, 0.068),
    sand: rgb(0.37, 0.335, 0.265),
    glass: rgb(0.50, 0.53, 0.56),
  };
  // muted, weathered container colours
  const CONTAINER = [rgb(0.13, 0.18, 0.24), rgb(0.25, 0.125, 0.10), rgb(0.13, 0.19, 0.15), rgb(0.30, 0.31, 0.32), rgb(0.54, 0.54, 0.52), rgb(0.33, 0.27, 0.15)];
  // a slightly lighter or darker copy of a palette colour
  const tone = (base, amt) => { const k = 1 + (rnd() * 2 - 1) * amt; return new THREE.Color().setRGB(base.r * k, base.g * k, base.b * k); };
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // ── scratch objects ───────────────────────────────────────────────────────
  const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _u = new THREE.Vector3();
  const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
  const AXIS_Y = new THREE.Vector3(0, 1, 0);
  const IDENT = new THREE.Matrix4();
  const mAt = (x, y, z, yaw) => new THREE.Matrix4().makeRotationY(yaw || 0).setPosition(x, y, z);

  // ── shared geometries, textures and materials ─────────────────────────────
  const cache = ctx.cache || {};
  const R = cache.site30 || (cache.site30 = makeResources());

  // Periodic, smoothly interpolated lattice noise (for tileable textures).
  function latticeNoise(g, cells, x, y) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const xa = ((x0 % cells) + cells) % cells, xb = (xa + 1) % cells;
    const ya = ((y0 % cells) + cells) % cells, yb = (ya + 1) % cells;
    const a = g[ya * cells + xa], b = g[ya * cells + xb], c = g[yb * cells + xa], d = g[yb * cells + xb];
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }
  function makeOctaves(list, q) {
    return list.map((o) => {
      const g = new Float32Array(o[0] * o[0]);
      for (let i = 0; i < g.length; i++) g[i] = q();
      return { cells: o[0], w: o[1], g };
    });
  }
  function finishTexture(tex, colorSpace, aniso) {
    tex.colorSpace = colorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = Math.max(1, aniso);
    tex.needsUpdate = true;
    return tex;
  }

  // Tileable blotchy noise, R = G = B in [lo, up]. Linear data: one copy multiplies
  // the albedo (map), another multiplies the roughness (roughnessMap reads G).
  // Each face of a unit primitive shows the whole tile, so on long members the
  // blotches stretch into streaks along the member.
  // Returns { tex, mean } so the material can cancel the map's average.
  function makeNoiseTexture(seed, lo, up, aniso) {
    const N = 128, data = new Uint8Array(N * N * 4);
    const octs = makeOctaves([[3, 0.32], [6, 0.26], [12, 0.20], [24, 0.13], [48, 0.09]], ctx.rng(seed));
    let sum = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let n = 0;
        for (let k = 0; k < octs.length; k++) n += octs[k].w * latticeNoise(octs[k].g, octs[k].cells, (x + 0.5) / N * octs[k].cells, (y + 0.5) / N * octs[k].cells);
        n = Math.min(1, Math.max(0, (n - 0.30) / 0.40));
        n = n * n * (3 - 2 * n);
        const v = Math.round(255 * (lo + (up - lo) * n)), i = (y * N + x) * 4;
        data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
        sum += v;
      }
    }
    const tex = finishTexture(new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType), THREE.NoColorSpace, Math.min(4, aniso));
    return { tex, mean: sum / (255 * N * N) };
  }

  // Cast concrete: mottling, a 4 x 4 grid of 6 m slabs with dark joints, a few small stains.
  function makeConcreteTexture(aniso) {
    const N = 256, SLAB = 64, q = ctx.rng(0xc0c2e7e);
    const octs = makeOctaves([[4, 0.34], [9, 0.26], [19, 0.20], [41, 0.20]], q);
    const slabTone = new Float32Array(16);
    for (let i = 0; i < 16; i++) slabTone[i] = 1 + (q() - 0.5) * 0.05;
    const mul = new Float32Array(N * N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let n = 0;
        for (let k = 0; k < octs.length; k++) n += octs[k].w * latticeNoise(octs[k].g, octs[k].cells, (x + 0.5) / N * octs[k].cells, (y + 0.5) / N * octs[k].cells);
        let m = 1 + (n - 0.5) * 0.26 + (q() - 0.5) * 0.05;
        m *= slabTone[(Math.floor(y / SLAB) % 4) * 4 + (Math.floor(x / SLAB) % 4)];
        const jx = x % SLAB, jy = y % SLAB, dj = Math.min(jx, SLAB - 1 - jx, jy, SLAB - 1 - jy);
        if (dj === 0) m *= 0.80; else if (dj === 1) m *= 0.95;
        mul[y * N + x] = m;
      }
    }
    for (let s = 0; s < 46; s++) {
      const cx = q() * N, cy = q() * N, rr = 1.2 + q() * 2.4, dk = 0.10 + q() * 0.08, r0 = Math.ceil(rr);
      for (let dy = -r0; dy <= r0; dy++) {
        for (let dx = -r0; dx <= r0; dx++) {
          const d = Math.hypot(dx, dy) / rr;
          if (d >= 1) continue;
          const xx = ((Math.floor(cx) + dx) % N + N) % N, yy = ((Math.floor(cy) + dy) % N + N) % N;
          mul[yy * N + xx] *= 1 - dk * (1 - d * d);
        }
      }
    }
    const enc = (v) => { v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); };
    const data = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      data[i * 4] = enc(PAL.conc.r * mul[i]); data[i * 4 + 1] = enc(PAL.conc.g * mul[i]); data[i * 4 + 2] = enc(PAL.conc.b * mul[i]); data[i * 4 + 3] = 255;
    }
    return finishTexture(new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType), THREE.SRGBColorSpace, Math.min(8, aniso));
  }

  function makeResources() {
    const caps = ctx.renderer && ctx.renderer.capabilities;
    const aniso = caps && caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 1;

    // gable roof: a unit prism, ridge along z, eaves at y = 0 (x = ±0.5), ridge at y = 1; flat-shaded
    const prism = new THREE.CylinderGeometry(1, 1, 1, 3, 1, false);
    prism.rotateX(-PI / 2); prism.translate(0, 0.5, 0); prism.scale(1 / Math.sqrt(3), 1 / 1.5, 1);
    const gable = prism.toNonIndexed(); gable.computeVertexNormals();
    prism.dispose();

    // earth berm: a unit frustum on a 1 x 1 base (y = 0 .. 1); flat-shaded
    const frustum = new THREE.CylinderGeometry(0.42 * Math.SQRT1_2, Math.SQRT1_2, 1, 4, 1, false, PI / 4);
    frustum.translate(0, 0.5, 0);
    const berm = frustum.toNonIndexed(); berm.computeVertexNormals();
    frustum.dispose();

    // Lathe profiles run counter-clockwise in (radius, height) so that the faces
    // point outward; every corner is entered twice to keep the edges hard.
    const lathe = (pairs, segments, phiStart, phiLength) => {
      const pts = [];
      for (let i = 0; i < pairs.length; i++) {
        const a = pairs[i], b = pairs[(i + 1) % pairs.length];
        pts.push(new THREE.Vector2(a[0], a[1]), new THREE.Vector2(b[0], b[1]));
      }
      const g = new THREE.LatheGeometry(pts, segments, phiStart, phiLength);
      g.normalizeNormals();
      return g;
    };
    const rO = C.MOUNT.radius, y1 = C.MOUNT.topY, y0 = y1 - RING_T, bv = 0.35;
    // the launch-mount table: a thick ring with bevelled edges
    const ring = lathe([[RING_RI, y0], [rO - bv, y0], [rO, y0 + bv], [rO, y1 - bv], [rO - bv, y1], [RING_RI + bv, y1], [RING_RI, y1 - bv]], HQ ? 64 : 32, 0, TAU);
    // its service platform: an annular sector of decking with an upstand along the outer edge
    const deck = lathe([[DECK_R0, y1 - 0.3], [DECK_R1, y1 - 0.3], [DECK_R1, y1 + 1.1], [DECK_R1 - 0.1, y1 + 1.1], [DECK_R1 - 0.1, y1], [DECK_R0, y1]],
      HQ ? 20 : 10, PI / 2 - DECK_A1, DECK_A1 - DECK_A0);

    const nR = HQ ? 28 : 16, nT = HQ ? 32 : 20;     // both divisible by four, so tank shells and their caps share vertices
    const geo = {
      box: new THREE.BoxGeometry(1, 1, 1),
      cyl: new THREE.CylinderGeometry(1, 1, 1, HQ ? 10 : 8, 1, false),      // pipes, masts
      rnd: new THREE.CylinderGeometry(1, 1, 1, nR, 1, false),               // large round parts seen closer
      tank: new THREE.CylinderGeometry(1, 1, 1, nT, 1, true),               // tank shells (capped by domes)
      dome: new THREE.SphereGeometry(1, nT, HQ ? 7 : 4, 0, TAU, 0, PI / 2),
      ball: new THREE.SphereGeometry(1, 14, 10),
      gable, berm, ring, deck,
    };

    const gn = makeNoiseTexture(0x9e11, 0.78, 1.0, aniso), rn = makeNoiseTexture(0x7a3f, 0.62, 1.0, aniso);
    const grime = gn.tex, rough = rn.tex;
    const concrete = makeConcreteTexture(aniso);
    const k = 1 / gn.mean;                           // cancels the mean of the grime map: instance colours are true albedo
    const std = (name, p) => { const m = new THREE.MeshStandardMaterial(p); m.name = name; return m; };
    const mat = {
      steel: std('site-steel', { color: rgb(k, k, k), roughness: Math.min(1, 0.75 / rn.mean), metalness: 0.3, map: grime, roughnessMap: rough }),
      paint: std('site-paint', { color: rgb(k, k, k), roughness: Math.min(1, 0.56 / rn.mean), metalness: 0.0, map: grime, roughnessMap: rough }),
      matte: std('site-matte', { color: rgb(k, k, k), roughness: 0.94, metalness: 0.0, map: grime }),
      // the slab lies 0.15 m above the terrain: a small depth bias keeps it clean from far, high cameras
      apron: std('site-apron', { color: rgb(1, 1, 1), roughness: 0.9, metalness: 0.0, map: concrete, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
    };
    return { geo, mat, tex: { grime, rough, concrete } };
  }

  // ── instance batching ─────────────────────────────────────────────────────
  // Collects instances per (geometry, material) and turns each bucket into one
  // InstancedMesh under `parent`. push()/pop() keep a stack of rigid transforms
  // so the same builder can be placed anywhere.
  function makeBatch(parent, label) {
    const buckets = new Map();
    const stack = [new THREE.Matrix4()];
    const tmp = new THREE.Matrix4();
    return {
      push(m) { stack.push(new THREE.Matrix4().multiplyMatrices(stack[stack.length - 1], m)); },
      pop() { if (stack.length > 1) stack.pop(); },
      point(x, y, z) { return new THREE.Vector3(x, y, z).applyMatrix4(stack[stack.length - 1]); },
      add(geoKey, matKey, local, color) {
        const key = geoKey + '/' + matKey;
        let bk = buckets.get(key);
        if (!bk) { bk = { geoKey, matKey, m: [], c: [] }; buckets.set(key, bk); }
        tmp.multiplyMatrices(stack[stack.length - 1], local);
        const e = tmp.elements;
        for (let i = 0; i < 16; i++) bk.m.push(e[i]);
        bk.c.push(color.r, color.g, color.b);
      },
      build() {
        buckets.forEach((bk, key) => {
          const count = bk.c.length / 3;
          const mesh = new THREE.InstancedMesh(R.geo[bk.geoKey], R.mat[bk.matKey], count);
          mesh.instanceMatrix.array.set(bk.m);
          mesh.instanceMatrix.needsUpdate = true;
          mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(bk.c), 3);
          mesh.frustumCulled = false;
          mesh.name = label + ':' + key;
          parent.add(mesh);
        });
      },
    };
  }

  // ── primitives ────────────────────────────────────────────────────────────
  // axis-aligned box (optionally turned about the vertical)
  function box(B, mat, c, cx, cy, cz, sx, sy, sz, yaw) {
    _p.set(cx, cy, cz); _s.set(sx, sy, sz);
    if (yaw) _q.setFromAxisAngle(AXIS_Y, yaw); else _q.identity();
    B.add('box', mat, _m.compose(_p, _q, _s), c);
  }
  // box-section member from A to B, w x h in section; (ux, uy, uz) hints where the h-axis should point
  function beam(B, mat, c, ax, ay, az, bx, by, bz, w, h, ux, uy, uz) {
    _a.set(ax, ay, az); _b.set(bx, by, bz);
    _z.subVectors(_b, _a);
    const len = _z.length();
    if (len < 1e-6) return;
    _z.multiplyScalar(1 / len);
    if (ux === undefined) { if (Math.abs(_z.y) > 0.999) _u.set(1, 0, 0); else _u.set(0, 1, 0); } else _u.set(ux, uy, uz);
    _x.crossVectors(_u, _z);
    if (_x.lengthSq() < 1e-6) { if (Math.abs(_z.x) < 0.9) _u.set(1, 0, 0); else _u.set(0, 0, 1); _x.crossVectors(_u, _z); }
    _x.normalize();
    _y.crossVectors(_z, _x);
    _m.makeBasis(_x, _y, _z);
    _m.scale(_s.set(w, h === undefined ? w : h, len));
    _m.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    B.add('box', mat, _m, c);
  }
  // round member from A to B
  function tube(B, mat, c, ax, ay, az, bx, by, bz, r, geoKey) {
    _a.set(ax, ay, az); _b.set(bx, by, bz);
    _z.subVectors(_b, _a);
    const len = _z.length();
    if (len < 1e-6) return;
    _z.multiplyScalar(1 / len);
    _q.setFromUnitVectors(AXIS_Y, _z);
    _p.addVectors(_a, _b).multiplyScalar(0.5);
    B.add(geoKey || 'cyl', mat, _m.compose(_p, _q, _s.set(r, len, r)), c);
  }
  // domed cap: base circle of radius r centred at (cx, cy, cz), bulging h along (dx, dy, dz)
  function dome(B, mat, c, cx, cy, cz, r, h, dx, dy, dz) {
    _z.set(dx, dy, dz).normalize();
    _q.setFromUnitVectors(AXIS_Y, _z);
    B.add('dome', mat, _m.compose(_p.set(cx, cy, cz), _q, _s.set(r, h, r)), c);
  }

  // Straight box truss along local +X between x0 and x1; outer bounds y in [yBot, yTop], z between zA and zB.
  // `faces` says which faces get diagonals: 1 = the zA side, 2 = the zB side, 4 = top, 8 = bottom.
  function boxTruss(B, mat, cChord, cBrace, x0, x1, yTop, yBot, zA, zB, bays, chord, brace, faces) {
    const zLo = Math.min(zA, zB) + chord / 2, zHi = Math.max(zA, zB) - chord / 2;
    const yT = yTop - chord / 2, yB = yBot + chord / 2;
    const bitLo = zA <= zB ? 1 : 2, bitHi = zA <= zB ? 2 : 1;
    const cb = () => tone(cBrace, 0.09);
    beam(B, mat, tone(cChord, 0.05), x0, yT, zLo, x1, yT, zLo, chord, chord);
    beam(B, mat, tone(cChord, 0.05), x0, yT, zHi, x1, yT, zHi, chord, chord);
    beam(B, mat, tone(cChord, 0.05), x0, yB, zLo, x1, yB, zLo, chord, chord);
    beam(B, mat, tone(cChord, 0.05), x0, yB, zHi, x1, yB, zHi, chord, chord);
    const dx = (x1 - x0) / bays;
    for (let i = 0; i <= bays; i++) {
      const x = x0 + i * dx;
      beam(B, mat, cb(), x, yB, zLo, x, yT, zLo, brace, brace, 1, 0, 0);
      beam(B, mat, cb(), x, yB, zHi, x, yT, zHi, brace, brace, 1, 0, 0);
      beam(B, mat, cb(), x, yT, zLo, x, yT, zHi, brace, brace);
      beam(B, mat, cb(), x, yB, zLo, x, yB, zHi, brace, brace);
      if (i === bays) break;
      const xn = x + dx, odd = i % 2 === 1;
      if (faces & bitLo) beam(B, mat, cb(), x, odd ? yT : yB, zLo, xn, odd ? yB : yT, zLo, brace, brace, 0, 0, 1);
      if (faces & bitHi) beam(B, mat, cb(), x, odd ? yB : yT, zHi, xn, odd ? yT : yB, zHi, brace, brace, 0, 0, 1);
      if (faces & 4) beam(B, mat, cb(), x, yT, odd ? zHi : zLo, xn, yT, odd ? zLo : zHi, brace, brace);
      if (faces & 8) beam(B, mat, cb(), x, yB, odd ? zLo : zHi, xn, yB, odd ? zHi : zLo, brace, brace);
    }
  }

  // ── the tower ─────────────────────────────────────────────────────────────
  // Tower-local coordinates: base centre at the origin, arms toward +X.
  function buildTower(B, armTopY, detail, withServiceArm, beaconOut) {
    const H = TOWER_H, inner = COL_C - COL_W / 2, coreH = 2.5;
    const FACE_N = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    // a point on face f: u along the face, off = distance outward from the face's centre plane
    const faceXZ = (f, u, off) => { const d = COL_C + off; return f === 0 ? [d, u] : f === 1 ? [-d, -u] : f === 2 ? [-u, d] : [u, -d]; };
    const cs = () => tone(PAL.steel, 0.08);

    // foundation block (pale concrete)
    box(B, 'matte', tone(PAL.conc, 0.03), 0, 0.45, 0, TOWER_W + 5, 1.5, TOWER_W + 5);

    // four corner columns, with a splice collar at every frame level
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? 1 : -1, sz = i & 2 ? 1 : -1;
      box(B, 'steel', tone(PAL.steel, 0.04), sx * COL_C, H / 2, sz * COL_C, COL_W, H, COL_W);
      if (detail) for (let k = 1; k < BAYS; k++) box(B, 'steel', tone(PAL.steel, 0.1), sx * COL_C, k * BAY, sz * COL_C, COL_W + 0.24, 0.42, COL_W + 0.24);
    }

    // horizontal frames every bay and X-bracing in every bay, on all four faces
    for (let f = 0; f < 4; f++) {
      const nx = FACE_N[f][0], nz = FACE_N[f][1];
      for (let k = 1; k <= BAYS; k++) {
        const a = faceXZ(f, -inner, 0), b = faceXZ(f, inner, 0);
        beam(B, 'steel', cs(), a[0], k * BAY, a[1], b[0], k * BAY, b[1], 0.55, 0.65);
      }
      for (let k = 0; k < BAYS; k++) {
        const y0 = k * BAY + 0.42, y1 = (k + 1) * BAY - 0.42, c = tone(PAL.steel, 0.1);
        // the two diagonals pass each other, one just outside and one just inside the face plane
        let a = faceXZ(f, -inner, 0.115), b = faceXZ(f, inner, 0.115);
        beam(B, 'steel', c, a[0], y0, a[1], b[0], y1, b[1], 0.45, 0.45, nx, 0, nz);
        a = faceXZ(f, -inner, -0.115); b = faceXZ(f, inner, -0.115);
        beam(B, 'steel', c, a[0], y1, a[1], b[0], y0, b[1], 0.45, 0.45, nx, 0, nz);
        if (detail) { const g = faceXZ(f, 0, 0); box(B, 'steel', c, g[0], (k + 0.5) * BAY, g[1], nx ? 0.72 : 1.15, 1.15, nx ? 1.15 : 0.72); }
      }
    }

    // plan bracing at every frame level: columns to the core corners, face beams to the core
    for (let k = 1; k <= BAYS; k++) {
      const y = k * BAY;
      for (let i = 0; i < 4; i++) {
        const sx = i & 1 ? 1 : -1, sz = i & 2 ? 1 : -1;
        beam(B, 'steel', tone(PAL.steelM, 0.08), sx * inner, y, sz * inner, sx * coreH, y, sz * coreH, 0.4, 0.45);
      }
      if (detail) for (let f = 0; f < 4; f++) {
        const a = faceXZ(f, 0, -0.3);
        beam(B, 'steel', tone(PAL.steelM, 0.08), a[0], y, a[1], FACE_N[f][0] * coreH, y, FACE_N[f][1] * coreH, 0.4, 0.45);
      }
    }

    // inner core: the stair and lift shaft, clad dark, with corner posts and floor bands
    box(B, 'steel', tone(PAL.steelD, 0.03), 0, H / 2, 0, 2 * coreH - 0.4, H, 2 * coreH - 0.4);
    for (let i = 0; i < 4; i++) {
      const sx = i & 1 ? 1 : -1, sz = i & 2 ? 1 : -1;
      box(B, 'steel', tone(PAL.steel, 0.05), sx * (coreH - 0.1), H / 2, sz * (coreH - 0.1), 0.4, H, 0.4);
    }
    const nBand = detail ? BAYS * 2 : BAYS;
    for (let j = 1; j < nBand; j++) box(B, 'steel', tone(PAL.steel, 0.12), 0, j * H / nBand, 0, 2 * coreH + 0.04, 0.32, 2 * coreH + 0.04);

    // zig-zag stair behind the core (on the -X side), one flight per half bay
    if (detail) {
      const xs = -(coreH + 1.25);
      for (let j = 0; j < 2 * BAYS; j++) {
        const y0 = j * BAY / 2, y1 = y0 + BAY / 2, dir = j % 2 === 0 ? 1 : -1;
        beam(B, 'steel', tone(PAL.galvD, 0.1), xs, y0, -dir * 2.0, xs, y1, dir * 2.0, 1.1, 0.28);
        box(B, 'steel', tone(PAL.galvD, 0.1), xs, y1 - 0.1, dir * 2.6, 1.3, 0.2, 1.3);
      }
    }

    // carriage rails on the faces the carriage wraps: +X, +Z and -Z
    const yR0 = 5, yR1 = H - 1.2, yRc = (yR0 + yR1) / 2, hR = yR1 - yR0;
    for (let s = -1; s <= 1; s += 2) {
      box(B, 'steel', tone(PAL.steelL, 0.05), HALF + 0.17, yRc, s * COL_C, 0.34, hR, 0.5);
      box(B, 'steel', tone(PAL.steelL, 0.05), COL_C, yRc, s * (HALF + 0.17), 0.5, hR, 0.34);
      box(B, 'steel', tone(PAL.steelL, 0.05), -COL_C, yRc, s * (HALF + 0.17), 0.5, hR, 0.34);
    }

    // top deck: a slab carrying deck plates (the seams show the slab), with a plated guard rail all round
    const deckTop = H + 0.45, dW = TOWER_W + 1.6, er = HALF + 0.74;
    box(B, 'steel', tone(PAL.steelD, 0.04), 0, H + 0.2, 0, dW, 0.5, dW);
    const nPl = detail ? 4 : 2, pl = (dW - 0.3) / nPl;
    for (let i = 0; i < nPl; i++) {
      for (let j = 0; j < nPl; j++) box(B, 'steel', tone(PAL.steel, 0.12), (i + 0.5 - nPl / 2) * pl, deckTop + 0.03, (j + 0.5 - nPl / 2) * pl, pl - 0.08, 0.06, pl - 0.08);
    }
    for (let s = -1; s <= 1; s += 2) {
      box(B, 'steel', cs(), 0, deckTop + 0.58, s * er, dW, 1.04, 0.08);
      box(B, 'steel', cs(), s * er, deckTop + 0.58, 0, 0.08, 1.04, dW - 0.1);
      box(B, 'steel', cs(), 0, deckTop + 1.13, s * er, dW + 0.08, 0.07, 0.16);
      box(B, 'steel', cs(), s * er, deckTop + 1.13, 0, 0.16, 0.07, dW - 0.28);
      if (detail) for (let k = 0; k <= 6; k++) {
        const u = (k / 6 - 0.5) * (dW - 0.3);
        box(B, 'steel', cs(), u, deckTop + 0.56, s * (er - 0.1), 0.12, 1.06, 0.12);
        box(B, 'steel', cs(), s * (er - 0.1), deckTop + 0.56, u, 0.12, 1.06, 0.12);
      }
    }
    box(B, 'steel', tone(PAL.steelL, 0.06), -4.4, deckTop + 1.2, 4.7, 2.2, 2.4, 2.0);                                 // stair head house

    // lattice head: carries the hoist sheaves out over the +X face
    const hx0 = -2.0, hx1 = 4.6, hx2 = 8.3, hz = 3.2, yTop = deckTop + 4.7, yS = deckTop + 3.3;
    for (let s = -1; s <= 1; s += 2) {
      box(B, 'steel', cs(), hx0, deckTop + 2.2, s * hz, 0.46, 4.4, 0.46);
      box(B, 'steel', cs(), hx1, deckTop + 2.2, s * hz, 0.46, 4.4, 0.46);
      beam(B, 'steel', cs(), hx0 - 0.3, yTop, s * hz, hx2 + 0.2, yTop, s * hz, 0.46, 0.56);                           // top chord, cantilevered
      const cx = cs();                                                                                                // X-lacing of the side panel
      beam(B, 'steel', cx, hx0 + 0.2, deckTop + 0.15, s * (hz + 0.09), hx1 - 0.2, yTop - 0.4, s * (hz + 0.09), 0.26, 0.26, 0, 0, 1);
      beam(B, 'steel', cx, hx0 + 0.2, yTop - 0.4, s * (hz - 0.09), hx1 - 0.2, deckTop + 0.15, s * (hz - 0.09), 0.26, 0.26, 0, 0, 1);
      beam(B, 'steel', cs(), 5.7, deckTop + 0.15, s * hz, hx2, yTop - 0.36, s * hz, 0.36, 0.36, 0, 0, 1);              // strut under the cantilever
      box(B, 'steel', cs(), SHEAVE_X, (yTop - 0.28 + yS - 0.3) / 2, s * hz, 0.4, yTop - 0.28 - (yS - 0.3), 0.36);     // axle hangers
    }
    for (const x of [hx0, 1.3, hx1, hx2]) beam(B, 'steel', cs(), x, yTop, -hz, x, yTop, hz, 0.4, 0.5);
    {
      const cx = cs();                                                                                                // plan and end lacing
      beam(B, 'steel', cx, hx0, yTop + 0.06, -hz, hx1, yTop + 0.06, hz, 0.2, 0.2);
      beam(B, 'steel', cx, hx0, yTop - 0.06, hz, hx1, yTop - 0.06, -hz, 0.2, 0.2);
      beam(B, 'steel', cx, hx0 + 0.09, deckTop + 0.15, -hz + 0.2, hx0 + 0.09, yTop - 0.4, hz - 0.2, 0.26, 0.26, 1, 0, 0);
      beam(B, 'steel', cx, hx0 - 0.09, yTop - 0.4, -hz + 0.2, hx0 - 0.09, deckTop + 0.15, hz - 0.2, 0.26, 0.26, 1, 0, 0);
    }
    tube(B, 'steel', tone(PAL.steelL, 0.05), SHEAVE_X, yS, -hz, SHEAVE_X, yS, hz, 0.2);
    const yYoke = armTopY + 3.05;                       // top of the carriage's lifting yoke
    for (const z of SHEAVE_Z) {
      tube(B, 'steel', tone(PAL.steelL, 0.08), SHEAVE_X, yS, z - 0.15, SHEAVE_X, yS, z + 0.15, SHEAVE_R, 'rnd');
      tube(B, 'steel', tone(PAL.steel, 0.08), SHEAVE_X, yS, z - 0.24, SHEAVE_X, yS, z + 0.24, 0.36);
      box(B, 'steel', PAL.steelD, SHEAVE_X + SHEAVE_R, (yS + yYoke) / 2, z, 0.18, yS - yYoke, 0.18);                  // hoist line
    }
    box(B, 'steel', tone(PAL.steelL, 0.06), -3.6, deckTop + 1.4, 0, 3.6, 2.8, 4.6);                                   // winch house
    for (let s = -1; s <= 1; s += 2) beam(B, 'steel', PAL.steelD, SHEAVE_X - 0.3, yS + SHEAVE_R - 0.03, s * 1.0, -1.9, deckTop + 2.75, s * 1.0, 0.16, 0.16);

    // lightning mast, to H + 10
    tube(B, 'steel', cs(), 1.3, yTop + 0.25, 0, 1.3, H + 7.9, 0, 0.3);
    tube(B, 'steel', cs(), 1.3, H + 7.9, 0, 1.3, H + 10, 0, 0.14);

    // obstruction beacons on two opposite corners of the head
    for (const bp of [[hx0, hz], [hx1, -hz]]) {
      box(B, 'steel', cs(), bp[0], yTop + 0.48, bp[1], 0.22, 0.4, 0.22);
      beaconOut.push(B.point(bp[0], yTop + 0.68 + BEACON_R, bp[1]));
    }

    // base: blast cladding low on the +X face, plant rooms beside the foundation
    box(B, 'steel', tone(PAL.steelD, 0.05), HALF + 0.12, 8.2, 0, 0.2, 16.0, 2 * inner - 0.1);
    box(B, 'paint', tone(PAL.ltgrey, 0.04), -2.5, 2.1, -(HALF + 4.6), 9.0, 4.8, 4.0);
    box(B, 'paint', tone(PAL.roof, 0.05), -2.5, 4.65, -(HALF + 4.6), 9.5, 0.3, 4.5);
    box(B, 'paint', tone(PAL.offwhite, 0.04), -(HALF + 4.4), 1.8, 2.5, 3.4, 4.2, 5.0);
    box(B, 'paint', tone(PAL.roof, 0.05), -(HALF + 4.4), 4.05, 2.5, 3.8, 0.3, 5.4);

    if (detail) {
      // propellant lines and a cable tray up the back (-X) face; two lines cross through the tower to the service arm
      const px = -(HALF + 0.58);
      const runs = [[-4.1, SERVICE_Y - 1.3], [-3.3, SERVICE_Y - 2.2]];
      for (const r of runs) {
        tube(B, 'steel', tone(PAL.steelL, 0.08), px, 0.6, r[0], px, r[1], r[0], 0.32);
        if (withServiceArm) tube(B, 'steel', tone(PAL.steelL, 0.08), px, r[1], r[0], HALF + 0.3, r[1], r[0], 0.32);
      }
      tube(B, 'steel', tone(PAL.steelL, 0.08), px, 0.6, -2.4, px, H - 8, -2.4, 0.26);
      box(B, 'steel', tone(PAL.galvD, 0.08), -(HALF + 0.3), H / 2, 2.6, 0.22, H - 1, 0.9);
      for (let k = 1; k < BAYS; k++) box(B, 'steel', cs(), -(HALF + 0.45), k * BAY + 0.9, -3.25, 0.5, 0.22, 2.6);
    }

    if (withServiceArm) {
      // the shorter service arm on the +X face, swung 35 degrees aside (toward -Z) out of the way of the catch
      B.push(mAt(HALF + 0.35, 0, -3.6, 35 * PI / 180));
      const yT = SERVICE_Y, yB = SERVICE_Y - 2.0;
      box(B, 'steel', cs(), 0.35, yT - 1.0, 0, 0.9, 2.8, 2.0);
      boxTruss(B, 'steel', PAL.steel, PAL.steel, 0.7, 16, yT, yB, -0.75, 0.75, detail ? 7 : 5, 0.3, 0.17, 15);
      box(B, 'steel', tone(PAL.steelD, 0.05), 8.35, yT - 1.0, 0, 15.3, 1.5, 0.1);            // pipe tray down the middle: keeps the arm solid from afar
      box(B, 'steel', tone(PAL.steelL, 0.06), 16.7, yT - 1.05, 0, 1.6, 2.5, 2.2);
      tube(B, 'steel', tone(PAL.steelL, 0.08), 16.9, yB - 1.6, 0, 16.9, yB - 0.2, 0, 0.26);
      for (let s = -1; s <= 1; s += 2) {
        tube(B, 'steel', tone(PAL.steelL, 0.08), 0.2, yT + 0.25, s * 0.38, 16.2, yT + 0.25, s * 0.38, 0.2);
        beam(B, 'steel', cs(), 0.1, yB - 5.6, s * 0.6, 7.2, yB + 0.1, s * 0.6, 0.3, 0.3, 0, 0, 1);
      }
      B.pop();
    }
  }

  // ── the arm carriage ──────────────────────────────────────────────────────
  // A heavy frame across the +X face, returning along the +Z and -Z faces. Tower-local coordinates.
  function buildCarriage(B, armTopY, detail) {
    const yc = armTopY - 2, yT = yc + 3.5, yBm = yc - 5.3, zP = 7.3, xF = HINGE_X;
    const cs = () => tone(PAL.steel, 0.07);

    // front frame: top and bottom beams pass above and below the arm roots
    box(B, 'steel', cs(), xF, yT, 0, 1.3, 1.4, 2 * zP + 1.2);
    box(B, 'steel', cs(), xF, yBm, 0, 1.3, 1.4, 2 * zP + 1.2);
    box(B, 'steel', cs(), xF, yc - 0.9, 0, 0.9, 0.9, 7.5);
    let c = cs();
    beam(B, 'steel', c, xF + 0.12, yc - 4.6, -3.75, xF + 0.12, yc - 1.35, 3.75, 0.45, 0.45, 1, 0, 0);
    beam(B, 'steel', c, xF - 0.12, yc - 1.35, -3.75, xF - 0.12, yc - 4.6, 3.75, 0.45, 0.45, 1, 0, 0);
    c = cs();
    beam(B, 'steel', c, xF + 0.12, yc - 0.45, -3.75, xF + 0.12, yc + 2.8, 3.75, 0.45, 0.45, 1, 0, 0);
    beam(B, 'steel', c, xF - 0.12, yc + 2.8, -3.75, xF - 0.12, yc - 0.45, 3.75, 0.45, 0.45, 1, 0, 0);

    for (let s = -1; s <= 1; s += 2) {
      box(B, 'steel', cs(), xF, yc - 0.9, s * 4.2, 1.0, 7.4, 0.9);                                              // centre posts
      box(B, 'steel', cs(), 5.5, yc - 0.9, s * zP, 1.7, 10.2, 1.2);                                             // corner posts
      tube(B, 'steel', tone(PAL.steelL, 0.06), xF, yc - 4.6, s * ARM_Z, xF, yc + 2.8, s * ARM_Z, 0.32, 'rnd');  // hinge pins
      // side frames along the +Z and -Z faces
      box(B, 'steel', cs(), -0.675, yT, s * zP, 10.65, 1.2, 1.2);
      box(B, 'steel', cs(), -0.675, yBm, s * zP, 10.65, 1.2, 1.2);
      box(B, 'steel', cs(), -5.4, yc - 0.9, s * zP, 1.2, 7.6, 1.2);
      box(B, 'steel', cs(), -0.4, yc - 0.9, s * zP, 0.8, 7.6, 0.8);
      for (const p of [[-4.8, -0.8], [0.0, 4.65]]) {
        const cx = cs();
        beam(B, 'steel', cx, p[0], yc - 4.6, s * (zP + 0.12), p[1], yc + 2.8, s * (zP + 0.12), 0.45, 0.45, 0, 0, 1);
        beam(B, 'steel', cx, p[0], yc + 2.8, s * (zP - 0.12), p[1], yc - 4.6, s * (zP - 0.12), 0.45, 0.45, 0, 0, 1);
      }
      // guide bogies running on the tower rails
      for (const gx of [-COL_C, COL_C]) {
        box(B, 'steel', tone(PAL.steelL, 0.08), gx, yT - 1.5, s * (HALF + 0.52), 1.5, 1.7, 0.36);
        box(B, 'steel', tone(PAL.steelL, 0.08), gx, yBm + 1.5, s * (HALF + 0.52), 1.5, 1.7, 0.36);
      }
      if (detail) {
        // walkway along the top of each side frame
        box(B, 'steel', tone(PAL.galvD, 0.08), -0.7, yT + 0.68, s * zP, 10.6, 0.16, 1.7);
        box(B, 'steel', tone(PAL.galvD, 0.08), -0.7, yT + 1.3, s * (zP + 0.8), 10.6, 1.1, 0.08);
      }
    }

    // lifting yoke under the hoist lines
    box(B, 'steel', cs(), xF, yc + 4.6, 0, 1.1, 0.9, 5.4);
    for (const z of SHEAVE_Z) box(B, 'steel', tone(PAL.steelL, 0.08), SHEAVE_X + SHEAVE_R, yc + 4.85, z, 0.5, 0.6, 0.36);
  }

  // ── a catch arm ───────────────────────────────────────────────────────────
  // Arm-local coordinates: origin on the hinge axis at the level of the arm top (the landing rail),
  // +x along the arm. side = +1 for the +Z arm, -1 for the -Z arm; the lateral coordinate w runs
  // from -0.8 (the face toward the vehicle) to +0.8 (the outer face), and z = side * w.
  // Nothing rises above y = 0 except the hinge knuckle.
  function buildArm(B, side, detail) {
    const L = ARM_LEN, x0 = 1.6, chord = 0.34, brace = 0.2, deckT = 0.2, bays = 15;
    const Z = (w) => side * w;
    const cs = () => tone(PAL.steel, 0.07);

    // hinge barrel and root lug
    tube(B, 'steel', tone(PAL.steelL, 0.05), 0, -6.55, 0, 0, 0.45, 0, 0.6, 'rnd');
    box(B, 'steel', cs(), 0.95, -deckT - chord / 2 - 0.02, 0, 2.0, chord, 1.2);
    box(B, 'steel', cs(), 0.95, -ARM_D + chord / 2 + 0.02, 0, 2.0, chord, 1.2);
    box(B, 'steel', cs(), 1.0, -ARM_D / 2 - 0.1, 0, 1.5, ARM_D - 0.9, 0.3);

    // box truss: plated on the side facing the vehicle, laced on the outer side, top and bottom
    boxTruss(B, 'steel', PAL.steel, PAL.steel, x0, L, -deckT, -ARM_D, Z(-ARM_W / 2), Z(ARM_W / 2), bays, chord, brace, 2 | 4 | 8);
    box(B, 'steel', tone(PAL.steelD, 0.05), (x0 + L) / 2, -ARM_D / 2 - 0.1, Z(-ARM_W / 2 + 0.06), L - x0, ARM_D - 0.6, 0.08);
    box(B, 'steel', cs(), L - 0.02, -ARM_D / 2 - 0.1, 0, 0.3, ARM_D - 0.24, ARM_W - 0.04);                       // tip plate

    // the landing rail: pale tan decking along the inner edge, carried by the inner chord and a stringer;
    // its top surface is y = 0 exactly. The outer part of the arm top stays open lattice.
    const plates = [5.6, 8.3, 6.8, 9.1, 6.4], total = 36.2, w0 = -ARM_W / 2, w1 = 0.15;
    let xa = x0;
    for (let i = 0; i < plates.length; i++) {
      const len = plates[i] * (L - 0.2 - x0) / total;
      box(B, 'paint', tone(PAL.rail, 0.05), xa + len / 2, -deckT / 2, Z((w0 + w1) / 2), len - 0.06, deckT, w1 - w0, i % 2 ? PI : 0);
      xa += len;
    }
    beam(B, 'steel', cs(), x0, -deckT - 0.11, Z(w1 - 0.1), L - 0.2, -deckT - 0.11, Z(w1 - 0.1), 0.2, 0.22);

    // knee brace: from the foot of the hinge up to the bottom chord
    const dxb = (L - x0) / bays, kx = x0 + 3 * dxb, ky = -ARM_D + 0.12, fy = -6.2, fx = 0.45;
    box(B, 'steel', cs(), 0.55, fy, 0, 1.3, 0.8, 1.4);
    for (let s = -1; s <= 1; s += 2) {
      const w = s * 0.5;
      beam(B, 'steel', cs(), fx, fy, Z(w), kx, ky, Z(w), 0.36, 0.4, 0, 0, 1);
      for (let i = 1; i <= 2; i++) {
        const x = x0 + i * dxb, yb = fy + (x - fx) / (kx - fx) * (ky - fy);
        beam(B, 'steel', cs(), x, yb, Z(w), x, -ARM_D + 0.2, Z(w), 0.24, 0.24, 1, 0, 0);
        if (s > 0) beam(B, 'steel', cs(), x, yb, Z(-0.5), x, yb, Z(0.5), 0.22, 0.22);
      }
      beam(B, 'steel', cs(), 0.5, -ARM_D - 0.1, Z(w), x0 + dxb, fy + (x0 + dxb - fx) / (kx - fx) * (ky - fy), Z(w), 0.22, 0.22, 0, 0, 1);
    }
    if (detail) {
      // service line slung under the outer bottom chord
      tube(B, 'steel', tone(PAL.steelL, 0.08), 1.0, -ARM_D - 0.16, Z(0.5), L - 1.5, -ARM_D - 0.16, Z(0.5), 0.12);
    }
  }

  // ── the launch mount ──────────────────────────────────────────────────────
  // Mount-local coordinates: origin on the ground under the centre of the opening.
  function buildMount(B, detail) {
    const top = C.MOUNT.topY, rO = C.MOUNT.radius, y0 = top - RING_T, legR = 8.3;
    const cs = () => tone(PAL.steel, 0.07), cl = () => tone(PAL.steelL, 0.08), cg = () => tone(PAL.galvD, 0.08);

    B.add('ring', 'steel', IDENT, tone(PAL.steel, 0.03));
    tube(B, 'matte', tone(PAL.scorch, 0.05), 0, -0.2, 0, 0, 0.66, 0, 8.4, 'rnd');                    // blast plate under the opening

    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) * PI / 3, ca = Math.cos(a), sa = Math.sin(a), cx = legR * ca, cz = legR * sa;
      tube(B, 'matte', tone(PAL.conc, 0.04), cx, -0.2, cz, cx, 2.6, cz, 2.5, 'rnd');                 // pale concrete pedestal
      tube(B, 'steel', cs(), cx, 2.6, cz, cx, y0 + 0.1, cz, 1.5, 'rnd');                             // leg
      tube(B, 'steel', cs(), cx, 2.6, cz, cx, 3.05, cz, 1.9, 'rnd');                                 // base flange
      tube(B, 'steel', tone(PAL.steelM, 0.07), cx, y0 - 1.5, cz, cx, y0 + 0.05, cz, 2.05, 'rnd');    // capital
      beam(B, 'steel', tone(PAL.steelM, 0.07), cx, y0 - 0.75, cz, legR * Math.cos(a + PI / 3), y0 - 0.75, legR * Math.sin(a + PI / 3), 0.9, 1.2);   // girder to the next leg
      box(B, 'steel', cl(), (rO + 0.5) * ca, y0 + 2.2, (rO + 0.5) * sa, 1.4, 3.0, 3.6, -a);          // equipment bay on the wall
      for (let j = -1; j <= 1; j++) {                                                                // pipe stubs between the legs
        const b = a + PI / 6 + j * 0.21, cb = Math.cos(b), sb = Math.sin(b);
        tube(B, 'steel', cl(), (rO - 0.3) * cb, y0 + 1.2, (rO - 0.3) * sb, (rO + 1.5) * cb, y0 + 1.2, (rO + 1.5) * sb, 0.4);
      }
    }
    // manifold ring around the table, fed by the stubs
    const nM = detail ? 32 : 20, rM = rO + 1.5;
    for (let i = 0; i < nM; i++) {
      const a0 = i * TAU / nM, a1 = (i + 1) * TAU / nM;
      tube(B, 'steel', cl(), rM * Math.cos(a0), y0 + 1.2, rM * Math.sin(a0), rM * Math.cos(a1), y0 + 1.2, rM * Math.sin(a1), 0.3);
    }
    // hold-down clamps around the opening
    const nC = detail ? 20 : 12;
    for (let i = 0; i < nC; i++) {
      const a = (i + 0.5) * TAU / nC;
      box(B, 'steel', cl(), (RING_RI + 0.95) * Math.cos(a), top + 0.27, (RING_RI + 0.95) * Math.sin(a), 1.2, 0.54, 0.8, -a);
    }

    // service platform on the tower side, level with the table top, on brackets off the wall
    B.add('deck', 'steel', IDENT, cg());
    const rMid = (DECK_R0 + DECK_R1) / 2, nBr = 8, da = (DECK_A1 - DECK_A0) / nBr;
    for (const a of [DECK_A0, DECK_A1]) box(B, 'steel', cg(), rMid * Math.cos(a), top - 0.15, rMid * Math.sin(a), DECK_R1 - DECK_R0, 0.3, 0.06, -a);
    for (let i = 0; i < nBr; i++) {
      const a = DECK_A0 + (i + 0.5) * da, m = (((a * 180 / PI - 30) % 60) + 60) % 60;
      if (Math.min(m, 60 - m) < 11) continue;                                                        // an equipment bay is in the way
      beam(B, 'steel', cs(), (DECK_R1 - 0.6) * Math.cos(a), top - 0.42, (DECK_R1 - 0.6) * Math.sin(a), (rO - 0.1) * Math.cos(a), y0 + 0.9, (rO - 0.1) * Math.sin(a), 0.3, 0.3);
    }
    // bridge from the platform to the tower's +X face
    const xFace = -(MOUNT_DX - HALF - 0.35), xOut = -DECK_R1;
    box(B, 'steel', cg(), (xFace + xOut) / 2, top - 0.15, 0, xOut - xFace + 0.1, 0.3, 2.4);
    for (let s = -1; s <= 1; s += 2) box(B, 'steel', cg(), (xFace + xOut) / 2, top + 0.55, s * 1.15, xOut - xFace, 1.1, 0.1);

    if (detail) {
      // access stair tower on the -Z side
      const zc = -(rO + 4.6), hw = 1.5, hd = 2.3, nL = 6;
      for (let i = 0; i < 4; i++) {
        const sx = i & 1 ? 1 : -1, sz = i & 2 ? 1 : -1;
        box(B, 'steel', cg(), sx * hw, (top + 1.1) / 2, zc + sz * hd, 0.26, top + 1.1, 0.26);
      }
      for (let j = 1; j <= nL; j++) {
        const y = j * top / nL, yp = (j - 1) * top / nL, dir = j % 2 ? 1 : -1;
        box(B, 'steel', cg(), 0, y - 0.1, zc, 2 * hw + 0.3, 0.2, 2 * hd + 0.3);
        beam(B, 'steel', cg(), dir * 0.75, yp, zc - dir * 1.7, dir * 0.75, y - 0.2, zc + dir * 1.7, 1.0, 0.24);
        for (let s = -1; s <= 1; s += 2) beam(B, 'steel', cg(), s * hw, yp + 0.2, zc - dir * hd, s * hw, y - 0.3, zc + dir * hd, 0.18, 0.18, 1, 0, 0);
      }
      box(B, 'steel', cg(), 0, top - 0.15, -(rO + 1.0), 2.0, 0.3, 2.8);
    }
  }

  // ── the concrete apron ────────────────────────────────────────────────────
  function hash2(ix, iz, seed) {
    let h = (Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 1274126177)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise2(x, z, seed) {
    const x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2(x0, z0, seed), b = hash2(x0 + 1, z0, seed), c = hash2(x0, z0 + 1, seed), d = hash2(x0 + 1, z0 + 1, seed);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  }
  // A slab with its top at APRON_TOP. Vertex colours carry the large-scale variation: mottling, stains
  // (scorching under the mount, grime around the tower: these also ground the structures, as nothing
  // casts a shadow) and sand creeping in from the edges; the map adds the grain and the joints.
  // stains: [x, z, inner radius, outer radius, strength]; tone0: overall brightness of the slab
  function makeApron(cx, cz, w, d, stains, seed, tone0) {
    const h = 1.0, cell = 4;
    const g = new THREE.BoxGeometry(w, h, d, Math.max(2, Math.round(w / cell)), 1, Math.max(2, Math.round(d / cell)));
    g.translate(cx, APRON_TOP - h / 2, cz);
    const pos = g.attributes.position, uv = g.attributes.uv, n = pos.count;
    const colr = new Float32Array(n * 3);
    const tr = PAL.sand.r / PAL.conc.r, tg = PAL.sand.g / PAL.conc.g, tb = PAL.sand.b / PAL.conc.b;
    for (let i = 0; i < n; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      uv.setXY(i, x / APRON_TILE, z / APRON_TILE);
      let k = tone0 * (1 + (vnoise2(x / 37, z / 37, seed) - 0.5) * 0.17 + (vnoise2(x / 11, z / 11, seed + 3) - 0.5) * 0.09);
      const blot = 0.75 + 0.5 * vnoise2(x / 9, z / 9, seed + 5);
      for (let j = 0; j < stains.length; j++) {
        const st = stains[j], r = Math.hypot(x - st[0], z - st[1]);
        k *= 1 - Math.min(0.6, (1 - smooth(st[2], st[3], r)) * st[4] * blot);
      }
      const e = Math.min(w / 2 - Math.abs(x - cx), d / 2 - Math.abs(z - cz));
      const sa = (1 - smooth(0.5, 9, e)) * (0.35 + 0.65 * vnoise2(x / 14, z / 14, seed + 9));
      colr[i * 3] = k * (1 + (tr - 1) * sa);
      colr[i * 3 + 1] = k * (1 + (tg - 1) * sa);
      colr[i * 3 + 2] = k * (1 + (tb - 1) * sa);
    }
    uv.needsUpdate = true;
    g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    const mesh = new THREE.Mesh(g, R.mat.apron);
    mesh.name = 'site:apron';
    return mesh;
  }

  // ── tank farm and plant pieces ────────────────────────────────────────────
  function vTank(B, x, z, r, h, cap, c0) {
    const c = tone(c0, 0.035), body = h - cap;
    tube(B, 'matte', tone(PAL.conc, 0.04), x, -0.3, z, x, 1.0, z, r + 0.55, 'rnd');
    tube(B, 'paint', c, x, 0.9, z, x, body, z, r, 'tank');
    dome(B, 'paint', c, x, body, z, r, cap, 0, 1, 0);
    for (let y = 9; y < body - 3; y += 8.5) tube(B, 'paint', tone(c0, 0.03), x, y, z, x, y + 0.32, z, r + 0.07, 'tank');   // stiffening bands
    tube(B, 'steel', tone(PAL.galv, 0.08), x, h - 0.3, z, x, h + 1.2, z, 0.45);                       // vent
    tube(B, 'steel', tone(PAL.galv, 0.08), x, h - 0.22, z, x, h - 0.06, z, 1.5, 'rnd');               // top platform
    tube(B, 'paint', tone(PAL.white, 0.05), x + 2.2, 0.6, z + r + 0.2, x + 2.2, body - 0.4, z + r + 0.2, 0.3);   // fill riser, on the rack side
    box(B, 'steel', tone(PAL.galv, 0.08), x - r - 0.3, body / 2 + 0.7, z - 1.2, 0.5, body - 1.0, 0.6);           // caged ladder
  }
  function hTank(B, x, z, r, len, c0) {                                                                // axis along x, on two saddles
    const c = tone(c0, 0.04), y = r + 1.5, hd = r * 0.55, half = len / 2 - hd;
    tube(B, 'paint', c, x - half, y, z, x + half, y, z, r, 'tank');
    dome(B, 'paint', c, x + half, y, z, r, hd, 1, 0, 0);
    dome(B, 'paint', c, x - half, y, z, r, hd, -1, 0, 0);
    for (let s = -1; s <= 1; s += 2) box(B, 'matte', tone(PAL.conc, 0.05), x + s * half * 0.62, (y - r * 0.5 - 0.3) / 2, z, 1.1, y - r * 0.5 + 0.3, r * 1.9);
    tube(B, 'steel', tone(PAL.galv, 0.08), x, y + r - 0.1, z, x, y + r + 0.7, z, 0.4);
  }
  function waterTank(B, x, z, r, h) {
    const c = tone(PAL.offwhite, 0.04);
    tube(B, 'matte', tone(PAL.conc, 0.04), x, -0.3, z, x, 0.5, z, r + 0.5, 'rnd');
    tube(B, 'paint', c, x, 0.4, z, x, h, z, r, 'tank');
    dome(B, 'paint', c, x, h, z, r, 1.35, 0, 1, 0);
    tube(B, 'paint', tone(PAL.offwhite, 0.03), x, h - 0.5, z, x, h - 0.1, z, r + 0.08, 'tank');
  }
  // Elevated pipe rack from (x0, z0) to (x1, z1): portal frames every 7 m, two tiers of pipes.
  function pipeRack(B, x0, z0, x1, z1, hgt, wid) {
    const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz), ax = -dz / len, az = dx / len;      // (ax, az): across the rack
    const n = Math.max(1, Math.round(len / 7)), cg = () => tone(PAL.galv, 0.08), yMid = hgt * 0.58;
    for (let i = 0; i <= n; i++) {
      const cx = x0 + dx * i / n, cz = z0 + dz * i / n;
      for (let s = -1; s <= 1; s += 2) beam(B, 'steel', cg(), cx + ax * s * wid / 2, -0.2, cz + az * s * wid / 2, cx + ax * s * wid / 2, hgt, cz + az * s * wid / 2, 0.36, 0.36);
      beam(B, 'steel', cg(), cx - ax * wid / 2, hgt, cz - az * wid / 2, cx + ax * wid / 2, hgt, cz + az * wid / 2, 0.36, 0.42);
      beam(B, 'steel', cg(), cx - ax * wid / 2, yMid, cz - az * wid / 2, cx + ax * wid / 2, yMid, cz + az * wid / 2, 0.3, 0.36);
    }
    for (let s = -1; s <= 1; s += 2) beam(B, 'steel', cg(), x0 + ax * s * wid / 2, hgt, z0 + az * s * wid / 2, x1 + ax * s * wid / 2, hgt, z1 + az * s * wid / 2, 0.3, 0.38);
    const pipes = [
      [hgt + 0.21, -1.35, 0.42, 'paint', PAL.white], [hgt + 0.21, -0.35, 0.30, 'steel', PAL.steelL], [hgt + 0.21, 0.45, 0.30, 'paint', PAL.white], [hgt + 0.21, 1.30, 0.38, 'steel', PAL.galv],
      [yMid + 0.18, -1.0, 0.34, 'steel', PAL.steelL], [yMid + 0.18, 0.2, 0.26, 'paint', PAL.white], [yMid + 0.18, 1.1, 0.30, 'steel', PAL.galv],
    ];
    for (const p of pipes) tube(B, p[3], tone(p[4], 0.06), x0 + ax * p[1], p[0] + p[2], z0 + az * p[1], x1 + ax * p[1], p[0] + p[2], z1 + az * p[1], p[2]);
  }
  // A building: len along local x (the ridge direction), dep along local z. ridge = 0 gives a flat roof.
  // doors: [offset along x, width, height] on the local +z wall.
  function shed(B, x, z, yaw, len, dep, eave, ridge, cWall, cRoof, doors) {
    B.push(mAt(x, 0, z, yaw));
    box(B, 'paint', tone(cWall, 0.04), 0, eave / 2 - 0.15, 0, len, eave + 0.3, dep);
    const cr = tone(cRoof, 0.05);
    if (ridge > 0) {
      _q.setFromAxisAngle(AXIS_Y, PI / 2);
      B.add('gable', 'paint', _m.compose(_p.set(0, eave + 0.12, 0), _q, _s.set(dep + 0.9, ridge, len + 0.9)), cr);
      box(B, 'paint', cr, 0, eave, 0, len + 0.9, 0.26, dep + 0.9);
    } else {
      box(B, 'paint', cr, 0, eave + 0.2, 0, len + 0.5, 0.45, dep + 0.5);
    }
    if (doors) for (const d of doors) box(B, 'paint', tone(PAL.door, 0.08), d[0], d[2] / 2, dep / 2 + 0.2, d[1], d[2], 0.7);
    B.pop();
  }
  function berm(B, x, z, yaw, len, wid, h) {
    _q.setFromAxisAngle(AXIS_Y, yaw);
    B.add('berm', 'matte', _m.compose(_p.set(x, -0.3, z), _q, _s.set(len, h + 0.3, wid)), tone(PAL.sand, 0.07));
  }
  function ventStack(B, x, z) {
    box(B, 'matte', tone(PAL.conc, 0.04), x, 0.5, z, 4.2, 1.6, 4.2);
    tube(B, 'steel', tone(PAL.steelL, 0.06), x, 1.2, z, x, 12, z, 0.85);
    tube(B, 'steel', tone(PAL.galv, 0.06), x, 12, z, x, 34.4, z, 0.55);
    tube(B, 'steel', tone(PAL.steel, 0.06), x, 34.4, z, x, 36, z, 0.8);
    for (const y of [12, 23.5]) tube(B, 'steel', tone(PAL.galv, 0.08), x, y, z, x, y + 0.25, z, 1.7, 'rnd');
    for (let k = 0; k < 3; k++) {
      const a = k * TAU / 3 + 0.5;
      beam(B, 'steel', tone(PAL.galv, 0.08), x + 4.2 * Math.cos(a), 0.3, z + 4.2 * Math.sin(a), x + 0.4 * Math.cos(a), 19, z + 0.4 * Math.sin(a), 0.3, 0.3);
    }
  }
  // A 30 m floodlight pole whose lamp bank faces (aimX, aimZ).
  function lightPole(B, x, z, aimX, aimZ) {
    B.push(mAt(x, 0, z, -Math.atan2(aimZ - z, aimX - x)));
    const cg = () => tone(PAL.galv, 0.06);
    box(B, 'matte', tone(PAL.conc, 0.05), 0, 0.35, 0, 1.8, 1.3, 1.8);
    tube(B, 'steel', cg(), 0, 1.0, 0, 0, 11, 0, 0.42);
    tube(B, 'steel', cg(), 0, 11, 0, 0, 21, 0, 0.34);
    tube(B, 'steel', cg(), 0, 21, 0, 0, 30, 0, 0.26);
    tube(B, 'steel', cg(), 0, 28.3, 0, 0, 28.5, 0, 1.3, 'rnd');
    // lamp bank: two rows of five floodlights on a frame
    for (let s = -1; s <= 1; s += 2) {
      box(B, 'steel', cg(), 0.12, 30.2 + s * 0.55, 0, 0.16, 0.16, 4.7);
      box(B, 'steel', cg(), 0.12, 30.2, s * 1.9, 0.16, 2.3, 0.16);
      for (let i = -2; i <= 2; i++) {
        box(B, 'steel', tone(PAL.steel, 0.1), 0.5, 30.2 + s * 0.55, i * 0.9, 0.6, 0.78, 0.78);
        box(B, 'paint', tone(PAL.glass, 0.05), 0.76, 30.2 + s * 0.55, i * 0.9, 0.2, 0.62, 0.62);
      }
    }
    B.pop();
  }

  // Tapered lattice boom along local +X (square section about the x axis).
  function latticeBoom(B, mat, col, len, sMax, sFoot, sTip, footLen, tipLen, bays, chord, lace) {
    const half = (x) => 0.5 * (x < footLen ? sFoot + (sMax - sFoot) * x / footLen : x > len - tipLen ? sTip + (sMax - sTip) * (len - x) / tipLen : sMax) - chord / 2;
    const cl = () => tone(col, 0.08);
    for (let i = 0; i < bays; i++) {
      const xa = len * i / bays, xb = len * (i + 1) / bays, ha = half(xa), hb = half(xb), fl = i % 2 === 0 ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        const sy = k & 1 ? 1 : -1, sz = k & 2 ? 1 : -1;
        beam(B, mat, tone(col, 0.05), xa, sy * ha, sz * ha, xb, sy * hb, sz * hb, chord, chord);
      }
      for (let s = -1; s <= 1; s += 2) {
        beam(B, mat, cl(), xa, s * ha, -fl * ha, xb, s * hb, fl * hb, lace, lace);
        beam(B, mat, cl(), xa, -fl * ha, s * ha, xb, fl * hb, s * hb, lace, lace, 0, 0, 1);
        beam(B, mat, cl(), xa, s * ha, -ha, xa, s * ha, ha, lace, lace);
        beam(B, mat, cl(), xa, -ha, s * ha, xa, ha, s * ha, lace, lace, 0, 0, 1);
      }
    }
  }
  // Crawler crane. Local coordinates: origin on the ground under the slewing centre, boom leaning toward +X.
  function buildCrane(B, beaconOut) {
    const ang = 72 * PI / 180, L = 75, footX = 2.6, footY = 3.0;
    const tipX = footX + L * Math.cos(ang), tipY = footY + L * Math.sin(ang);
    const cd = () => tone(PAL.craneD, 0.08), cr = () => tone(PAL.crane, 0.06);
    for (let s = -1; s <= 1; s += 2) box(B, 'steel', tone(PAL.steelD, 0.08), 0, 0.6, s * 3.6, 10.5, 1.5, 1.4);     // crawler tracks
    box(B, 'steel', cd(), 0, 1.25, 0, 6.5, 0.9, 6.2);                                                               // car body
    box(B, 'paint', tone(rgb(0.17, 0.052, 0.034), 0.06), -2.2, 3.25, 0, 9.5, 2.9, 3.6);                             // machinery house
    box(B, 'paint', cd(), 3.4, 3.3, 2.5, 2.4, 2.4, 1.5);                                                            // operator's cab
    box(B, 'paint', tone(PAL.glass, 0.05), 4.45, 3.55, 2.5, 0.5, 1.3, 1.3);
    box(B, 'steel', cd(), -8.2, 3.5, 0, 2.6, 3.8, 5.8);                                                             // counterweight
    B.push(new THREE.Matrix4().makeRotationZ(ang).setPosition(footX, footY, 0));
    latticeBoom(B, 'paint', PAL.crane, L, 2.5, 0.9, 1.0, 7, 9, HQ ? 26 : 16, 0.42, 0.24);
    // a web down the middle of the boom: from two kilometres the lattice alone would thin out to nothing
    box(B, 'paint', cr(), L / 2, 0, 0, L - 8, 1.1, 0.06);
    B.pop();
    // derrick mast, pendants to the boom tip, backstays to the counterweight
    const mx = -8.6, my = 23;
    for (let s = -1; s <= 1; s += 2) {
      beam(B, 'paint', cr(), -0.8, 4.4, s * 1.5, mx, my, s * 0.9, 0.5, 0.5, 0, 0, 1);
      beam(B, 'steel', PAL.steelD, mx, my, s * 0.9, tipX - 0.3, tipY - 0.2, s * 0.6, 0.42, 0.3, 0, 0, 1);
      beam(B, 'steel', PAL.steelD, mx, my, s * 0.9, -8.4, 5.3, s * 1.6, 0.4, 0.3, 0, 0, 1);
    }
    beam(B, 'paint', cr(), mx, my, -0.9, mx, my, 0.9, 0.4, 0.4);
    beam(B, 'paint', cr(), -4.7, 13.7, -1.2, -4.7, 13.7, 1.2, 0.3, 0.3);
    // boom head, hoist line and hook block
    tube(B, 'steel', PAL.steelD, tipX + 0.2, tipY, -0.8, tipX + 0.2, tipY, 0.8, 0.7, 'rnd');
    box(B, 'steel', PAL.steelD, tipX + 0.9, (tipY + 31) / 2, 0, 0.3, tipY - 31, 0.3);
    box(B, 'steel', cd(), tipX + 0.9, 30.2, 0, 1.3, 1.8, 0.8);
    beaconOut.push(B.point(tipX + 0.2, tipY + 0.75 + BEACON_R, 0));
  }

  // Tanks, pipework, buildings, containers and berms between the two pads (world coordinates).
  function buildPlant(B) {
    // blast berm between pad A and the tanks (with a gap for the pipe rack), and berms on the outer sides
    berm(B, 103, -62, PI / 2 + 0.03, 40, 15, 5.5);
    berm(B, 104, -113, PI / 2 - 0.04, 38, 15, 5.2);
    berm(B, 150, -193, 0.03, 62, 14, 4.2);
    berm(B, 207, -197, -0.06, 44, 13, 3.8);
    berm(B, 238, -84, PI / 2 + 0.05, 54, 14, 4.6);
    berm(B, 236, -150, PI / 2 - 0.08, 46, 13, 4.0);

    // five horizontal tanks on saddles, and their header
    for (let i = 0; i < 5; i++) {
      const z = -48 - i * 7.5;
      hTank(B, 136, z, 2.1, 26, PAL.white);
      tube(B, 'steel', tone(PAL.steelL, 0.1), 148.6, 2.2, z, 151.5, 2.2, z, 0.26);
    }
    tube(B, 'steel', tone(PAL.steelL, 0.1), 151.5, 2.2, -46, 151.5, 2.2, -86.2, 0.34);
    tube(B, 'steel', tone(PAL.steelL, 0.1), 151.5, 2.2, -86.2, 151.5, 6.4, -86.2, 0.34);

    // the row of seven vertical tanks, each fed from the rack
    for (let i = 0; i < VT.h.length; i++) {
      const x = VT.x0 + i * VT.dx;
      vTank(B, x, VT.z, 4.5, VT.h[i], 2.2, PAL.white);
      tube(B, 'steel', tone(PAL.steelL, 0.1), x + 2.2, 1.6, VT.z + 14.4, x + 2.2, 6.4, VT.z + 14.4, 0.3);
      tube(B, 'steel', tone(PAL.steelL, 0.1), x + 2.2, 1.6, VT.z + 14.4, x + 2.2, 1.6, VT.z + 4.6, 0.3);
    }
    waterTank(B, 124, -142, 7.5, 9.5);
    waterTank(B, 144, -142, 7.5, 9.5);

    // pipe rack: along the tank rows, then down the edge of pad A to a duct bank and a trench in to the mount
    pipeRack(B, 78, -88, 204, -88, 6.0, 4.2);
    pipeRack(B, 78, -38, 78, -86, 6.0, 4.2);
    for (const x of [77.2, 78.9]) tube(B, 'steel', tone(PAL.steelL, 0.1), x, 0.5, -37.0, x, 6.5, -37.0, 0.4);
    box(B, 'matte', tone(PAL.conc, 0.05), 54.65, 0.18, -36, 49.3, 0.96, 2.6);
    box(B, 'matte', tone(PAL.conc, 0.05), 30, 0.18, -23.9, 2.6, 0.96, 26.8);
    ventStack(B, 67, -41);

    // process plant: cold box, columns and skids
    box(B, 'paint', tone(PAL.offwhite, 0.03), 172, 11.1, -134, 6.5, 22.8, 6.5);
    box(B, 'steel', tone(PAL.galv, 0.06), 172, 22.65, -134, 7.3, 0.3, 7.3);
    for (const p of [[180.5, -131, 18], [183.5, -135, 15], [180.5, -138.5, 12.5]]) {
      const c = tone(PAL.white, 0.04);
      tube(B, 'paint', c, p[0], -0.3, p[1], p[0], p[2], p[1], 1.25, 'tank');
      dome(B, 'paint', c, p[0], p[2], p[1], 1.25, 0.7, 0, 1, 0);
    }
    for (let i = 0; i < 4; i++) box(B, 'paint', tone(PAL.ltgrey, 0.06), 158, 1.25, -122 - i * 6.5, 7, 3.1, 3.6);

    // buildings and sheds
    shed(B, 197, -164, 0, 44, 20, 9.0, 3.5, PAL.offwhite, PAL.ltgrey, [[-12, 7, 6.5], [6, 7, 6.5]]);     // high-bay hall
    shed(B, 141, -170, 0, 26, 11, 5.5, 0, PAL.ltgrey, PAL.roof, [[-6, 2.4, 3.0]]);                        // control building
    for (let i = 0; i < 3; i++) box(B, 'paint', tone(PAL.galv, 0.08), 133 + i * 7.5, 6.45, -171, 3.2, 1.3, 2.4);
    shed(B, 165, -152, 0, 12, 8, 4.2, 1.3, PAL.ltgrey, PAL.roof, [[0, 3.2, 3.2]]);                        // substation
    for (let i = 0; i < 3; i++) box(B, 'paint', tone(PAL.roof, 0.08), 160.5 + i * 4.2, 1.3, -160.5, 2.6, 3.0, 2.2);
    shed(B, 114, -152, PI / 2, 9, 7, 4.0, 0, PAL.offwhite, PAL.roof, null);                               // pump house
    shed(B, 222, -112, -PI / 2, 34, 12, 5.0, 1.8, PAL.offwhite, PAL.ltgrey, [[-8, 4, 4], [7, 4, 4]]);     // workshop
    for (let i = 0; i < 3; i++) box(B, 'paint', tone(PAL.white, 0.05), 160 + i * 14.5, 1.45, -182 - i * 1.2, 12, 3.2, 3.2, 0.04 * i);   // site cabins

    // shipping containers in muted colours
    const cont = (x, y, z, yaw) => box(B, 'paint', tone(CONTAINER[Math.floor(rnd() * CONTAINER.length)], 0.1), x, y, z, 12.2, 2.6, 2.44, yaw);
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 4; i++) {
        if (r === 2 && i === 3) continue;
        const x = 168 + i * 13.1 + r * 1.5, z = -46 - r * 5.2, yaw = (rnd() - 0.5) * 0.03;
        cont(x, 1.3, z, yaw);
        if (rnd() < 0.42) cont(x + (rnd() - 0.5) * 0.3, 3.9, z, yaw);
      }
    }
    cont(214, 1.3, -70, PI / 2 + 0.05);
    cont(218.5, 1.3, -68, PI / 2 - 0.03);
    // a few things beside pad B
    shed(B, TB.x - 30, TB.z + 24, 0.1, 10, 6, 3.6, 0, PAL.offwhite, PAL.roof, null);
    cont(TB.x - 16, 1.3, TB.z + 34, 0.02);
    cont(TB.x - 15.6, 1.3, TB.z + 37, 0.0);
  }

  // ── assemble ──────────────────────────────────────────────────────────────
  const group = new THREE.Group();
  group.name = 'site';
  const world = makeBatch(group, 'site');
  const beaconA = [], beaconB = [], beaconCrane = [];

  // pad A: catch tower, carriage and mount (the two arms follow, as groups of their own)
  world.push(mAt(TA.x, 0, TA.z, 0));
  buildTower(world, C.ARM_TOP_Y, HQ, true, beaconA);
  buildCarriage(world, C.ARM_TOP_Y, HQ);
  world.push(mAt(MOUNT_DX, 0, MOUNT_DZ, 0));
  buildMount(world, HQ);
  world.pop();
  world.pop();

  const armGroups = [];                                // [+Z arm, -Z arm]
  for (let side = 1; side >= -1; side -= 2) {
    const g = new THREE.Group();
    g.name = side > 0 ? 'site:arm+z' : 'site:arm-z';
    g.position.set(TA.x + HINGE_X, C.ARM_TOP_Y, TA.z + side * ARM_Z);
    const b = makeBatch(g, g.name);
    buildArm(b, side, HQ);
    b.build();
    group.add(g);
    armGroups.push(g);
  }

  // pad B: the same tower (without the service arm), its arms parked low and open (baked in: they never move)
  world.push(mAt(TB.x, 0, TB.z, 0));
  buildTower(world, TB.armTopY, HQ, false, beaconB);
  buildCarriage(world, TB.armTopY, HQ);
  for (let side = 1; side >= -1; side -= 2) {
    world.push(mAt(HINGE_X, TB.armTopY, side * ARM_Z, -side * OPEN_RAD));
    buildArm(world, side, false);
    world.pop();
  }
  world.push(mAt(MOUNT_DX, 0, MOUNT_DZ, 0));
  buildMount(world, HQ);
  world.pop();
  world.pop();

  buildPlant(world);

  // crawler crane beside pad B, its boom leaning toward +X as in the photograph
  world.push(mAt(246, 0, -298, -8 * PI / 180));
  buildCrane(world, beaconCrane);
  world.pop();

  // floodlight poles around the two pads, aimed at them
  const aimA = [TA.x + 20, TA.z], aimB = [TB.x + 13, TB.z];
  for (const p of [[-88, 36], [-30, 47], [93, 44], [-32, -52], [56, -53]]) lightPole(world, p[0], p[1], aimA[0], aimA[1]);
  for (const p of [[TB.x - 34, TB.z + 39], [TB.x + 62, TB.z + 39], [TB.x + 14, TB.z - 48]]) lightPole(world, p[0], p[1], aimB[0], aimB[1]);

  world.build();

  // aprons under the two pads, and a hardstand under the tank farm and plant (so that they stand on
  // graded ground wherever the terrain's clearings happen to end). The darker patches sit under the big objects.
  group.add(makeApron(TA.x + 20, TA.z - 4, 150, 110, [[TA.x + MOUNT_DX, TA.z + MOUNT_DZ, 10, 34, 0.55], [TA.x, TA.z, 8, 19, 0.3]], 11, 1.0));
  group.add(makeApron(TB.x + 13, TB.z, 112, 88, [[TB.x + MOUNT_DX, TB.z + MOUNT_DZ, 10, 28, 0.28], [TB.x, TB.z, 8, 19, 0.22]], 29, 1.0));
  const plantStains = [[136, -63, 11, 23, 0.16], [124, -142, 6.5, 11, 0.2], [144, -142, 6.5, 11, 0.2], [197, -164, 13, 26, 0.12], [172, -134, 3, 8, 0.2], [141, -170, 8, 17, 0.1]];
  for (let i = 0; i < VT.h.length; i++) plantStains.push([VT.x0 + i * VT.dx, VT.z, 3.5, 8.5, 0.24]);
  group.add(makeApron(165, -115, 138, 154, plantStains, 47, 0.9));

  // ── obstruction beacons ───────────────────────────────────────────────────
  const beaconSets = [];
  function addBeacons(points, period, phase) {
    const mat = new THREE.MeshStandardMaterial({ color: rgb(0.16, 0.012, 0.01), roughness: 0.35, metalness: 0.0, emissive: rgb(1.0, 0.07, 0.035), emissiveIntensity: 0 });
    mat.name = 'site-beacon';
    const items = points.map((p) => {
      const mesh = new THREE.Mesh(R.geo.ball, mat);
      mesh.name = 'site:beacon';
      mesh.position.copy(p);
      mesh.scale.setScalar(BEACON_R);
      group.add(mesh);
      return { mesh, pos: p.clone() };
    });
    beaconSets.push({ mat, items, period, phase });
  }
  addBeacons(beaconA, 1.0, 0.0);
  addBeacons(beaconB, 1.06, 0.31);
  addBeacons(beaconCrane, 0.94, 0.67);

  // ── interface ─────────────────────────────────────────────────────────────
  // 0 = open (each arm swung outward by C.ARM.openDeg about its hinge), 1 = closed (parallel to X).
  // The angle is linear in closed01, so the easing authored in the choreography is kept as it is.
  function setArms(closed01) {
    let c = +closed01;
    if (!(c > 0)) c = 0; else if (c > 1) c = 1;
    const a = OPEN_RAD * (1 - c);
    armGroups[0].rotation.y = -a;                      // +Z arm swings toward +Z
    armGroups[1].rotation.y = a;                       // -Z arm swings toward -Z
  }

  const _cam = new THREE.Vector3(), _bp = new THREE.Vector3();
  // Beacons only: a pure function of timeline time (and of the camera, for their on-screen size).
  function update(state) {
    const t = state && Number.isFinite(state.t) ? state.t : (ctx.uTime ? ctx.uTime.value : 0);
    const cam = state ? state.camera : null;
    let pxPerMetre = 0;                                // pixels covered by one metre seen from one metre away
    if (cam && cam.isPerspectiveCamera) {
      const canvas = ctx.renderer ? ctx.renderer.domElement : null;
      const hPx = canvas && canvas.height > 0 ? canvas.height : 1080;
      pxPerMetre = hPx * (cam.zoom || 1) / (2 * Math.tan(cam.fov * PI / 360));
      _cam.setFromMatrixPosition(cam.matrixWorld);
    }
    for (let i = 0; i < beaconSets.length; i++) {
      const set = beaconSets[i];
      const ph = t / set.period + set.phase, f = ph - Math.floor(ph);
      set.mat.emissiveIntensity = BEACON_RADIANCE * smooth(0.0, 0.07, f) * (1 - smooth(0.42, 0.58, f));
      if (pxPerMetre <= 0) continue;
      // far away a lamp would be smaller than a pixel and sparkle: keep it at least BEACON_MIN_PX in radius
      for (let j = 0; j < set.items.length; j++) {
        const it = set.items[j];
        const d = _bp.copy(it.pos).applyMatrix4(group.matrixWorld).distanceTo(_cam);
        it.mesh.scale.setScalar(Math.min(Math.max(BEACON_MIN_PX * d / pxPerMetre, BEACON_R), BEACON_R * 10));
      }
    }
  }

  setArms(0);
  update(null);

  return { group, setArms, update };
}
