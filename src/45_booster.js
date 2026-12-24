// ─────────────────────────────────────────────────────────────────────────────
// 45_booster.js — the booster model (pure drawing; all motion comes from the host).
//
//   createBooster(ctx) -> { group, setFins(three angles), setGlow(centre3, midGroups4),
//                           engineAnchors, midAnchors, nozzleRadius }
//
// Local frame, as for the ship: origin at mid-length, +Y up the hull, engines at
// -Y. Two of the three grid fins lie along +Z and -Z, over the tower's arms, and
// carry the catch points; the third points to +X, away from the tower.
//
// Proportions follow the published length, diameter and engine count. The fin
// size is an estimate from press reports (see C.BOOSTER); fittings are by eye.
// ─────────────────────────────────────────────────────────────────────────────

function createBooster(ctx) {
  const B = C.BOOSTER, R = B.radius, HALF = B.length / 2, PIN = B.catchPinY;
  const low = ctx.quality.tier === 'low';
  const TAU = Math.PI * 2;
  const RING_H = 3.4;                                      // the open hot-stage ring on top
  const Y_HULL = HALF - RING_H;
  const group = new THREE.Group();
  group.name = 'booster';

  // ── merged geometry: everything that shares a material becomes one mesh ──
  const M4 = new THREE.Matrix4(), P0 = new THREE.Vector3(), Q0 = new THREE.Quaternion(), S0 = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0), DIR = new THREE.Vector3();
  function merger() {
    const pos = [], nor = [], idx = [];
    const v = new THREE.Vector3(), nm = new THREE.Matrix3();
    const add = (geo, m) => {
      const p = geo.attributes.position, n = geo.attributes.normal, base = pos.length / 3;
      nm.getNormalMatrix(m);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m); pos.push(v.x, v.y, v.z);
        v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nor.push(v.x, v.y, v.z);
      }
      for (let i = 0; i < geo.index.count; i++) idx.push(base + geo.index.getX(i));
    };
    return {
      box(x, y, z, sx, sy, sz, ry) { add(BOX, M4.compose(P0.set(x, y, z), Q0.setFromAxisAngle(UP, ry || 0), S0.set(sx, sy, sz))); },
      rod(a, b, r) {
        DIR.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const len = DIR.length();
        add(ROD, M4.compose(P0.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), Q0.setFromUnitVectors(UP, DIR.divideScalar(len)), S0.set(r, len, r)));
      },
      put(geo, x, y, z) { add(geo, M4.makeTranslation(x, y, z)); },
      mesh(mat, name) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
        g.setIndex(idx);
        const m = new THREE.Mesh(g, mat); m.name = name;
        return m;
      },
    };
  }
  const BOX = new THREE.BoxGeometry(1, 1, 1), ROD = new THREE.CylinderGeometry(1, 1, 1, 8, 1);

  // ── stainless steel: colour and roughness painted once, metres to pixels ──
  function steelMaps() {
    const W = low ? 512 : 1024, H = low ? 1024 : 2048, L = 2 * HALF, CIRC = TAU * R;
    const make = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.setTransform(W / CIRC, 0, 0, -H / L, 0, H); return [c, g]; };
    const [cc, g] = make(), [cr, q] = make();
    const rnd = ctx.rng(23016);
    g.fillStyle = 'rgb(226,228,231)'; g.fillRect(0, 0, CIRC, L);
    q.fillStyle = 'rgb(0,130,255)'; q.fillRect(0, 0, CIRC, L);
    const RING = 1.83;
    for (let y = 0; y < L; y += RING) {                    // one barrel section after another, none quite the same tone
      g.fillStyle = rnd() < 0.5 ? 'rgba(52,56,64,' + (0.02 + 0.09 * rnd()) + ')' : 'rgba(255,255,255,' + 0.16 * rnd() + ')';
      g.fillRect(0, y, CIRC, RING);
      q.fillStyle = 'rgba(0,' + Math.round(95 + 75 * rnd()) + ',255,0.5)'; q.fillRect(0, y, CIRC, RING);
    }
    for (let k = 0; k < (low ? 260 : 620); k++) {          // streaks down the hull
      const x = rnd() * CIRC, y = rnd() * L, len = 1 + 15 * rnd() * rnd(), w = 0.03 + 0.10 * rnd();
      g.fillStyle = rnd() < 0.65 ? 'rgba(48,50,56,' + (0.03 + 0.07 * rnd()) + ')' : 'rgba(255,255,255,' + (0.03 + 0.08 * rnd()) + ')';
      g.fillRect(x, y, w, len);
    }
    for (let y = RING; y < L; y += RING) {                 // weld beads
      g.fillStyle = 'rgba(112,98,80,0.13)'; g.fillRect(0, y - 0.12, CIRC, 0.24);
      g.fillStyle = 'rgba(52,54,60,0.55)'; g.fillRect(0, y - 0.03, CIRC, 0.06);
    }
    const shade = (y0, y1, rgb, a) => {                    // a at y0, fading to nothing at y1
      const s = g.createLinearGradient(0, y0, 0, y1); s.addColorStop(0, 'rgba(' + rgb + ',' + a + ')'); s.addColorStop(1, 'rgba(' + rgb + ',0)');
      g.fillStyle = s; g.fillRect(0, Math.min(y0, y1), CIRC, Math.abs(y1 - y0));
    };
    shade(0, 15, '34,29,26', 0.72);                        // soot drawn up from the engines
    shade(L - RING_H, L - RING_H - 9, '52,42,34', 0.5);    // scorched by the ship's engines at staging
    for (let k = 0; k < 60; k++) { const x = rnd() * CIRC; g.fillStyle = 'rgba(30,26,24,' + 0.16 * rnd() + ')'; g.fillRect(x, 0, 0.3 + 0.9 * rnd(), 5 + 20 * rnd()); }
    const tex = (c, srgb) => {
      const t = new THREE.CanvasTexture(c);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      t.anisotropy = Math.max(1, ctx.renderer.capabilities.getMaxAnisotropy());
      return t;
    };
    return [tex(cc, true), tex(cr, false)];
  }
  const [colour, rough] = steelMaps();
  const steel = new THREE.MeshStandardMaterial({ color: 0xd2d4d7, metalness: 0.82, roughness: 0.85, map: colour, roughnessMap: rough });
  const plain = new THREE.MeshStandardMaterial({ color: 0xa4a7ab, metalness: 0.7, roughness: 0.42 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x3c3f43, metalness: 0.8, roughness: 0.55 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x6b6763, metalness: 0.55, roughness: 0.5 });
  const bay = new THREE.MeshStandardMaterial({ color: 0x141415, metalness: 0.2, roughness: 0.85, side: THREE.DoubleSide });
  const bellMat = new THREE.MeshStandardMaterial({ color: 0x5b5652, metalness: 0.8, roughness: 0.45, side: THREE.DoubleSide });

  // ── hull ──
  const seg = low ? 48 : 72;
  const hullGeo = new THREE.CylinderGeometry(R, R, Y_HULL + HALF, seg, 1, true);
  hullGeo.translate(0, (Y_HULL - HALF) / 2, 0);
  {
    const uv = hullGeo.attributes.uv, top = (Y_HULL + HALF) / (2 * HALF);
    for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * top);
  }
  const hull = new THREE.Mesh(hullGeo, steel); hull.name = 'boosterHull';
  const domeGeo = new THREE.SphereGeometry(R - 0.02, seg, 14, 0, TAU, 0, Math.PI / 2);
  domeGeo.scale(1, 0.56, 1); domeGeo.translate(0, Y_HULL, 0);
  const dome = new THREE.Mesh(domeGeo, dark); dome.name = 'boosterDome';
  const floorGeo = new THREE.CircleGeometry(R, seg); floorGeo.rotateX(Math.PI / 2); floorGeo.translate(0, -HALF + 0.25, 0);
  group.add(hull, dome, new THREE.Mesh(floorGeo, bay));

  // ── hot-stage ring: struts between two hoops, the dome showing through ──
  const trim = merger();
  const hoop = (y, r, h, t) => { const g = new THREE.TorusGeometry(r, 1, 6, seg); g.rotateX(Math.PI / 2); g.scale(1, h, 1); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), d = Math.hypot(x, z), k = (r + (d - r) * t) / d; p.setX(i, x * k); p.setZ(i, z * k); } g.computeVertexNormals(); trim.put(g, 0, y, 0); };
  hoop(Y_HULL + 0.12, R - 0.05, 0.22, 0.16);
  hoop(HALF - 0.28, R - 0.12, 0.28, 0.24);
  const BAYS = 20;
  for (let i = 0; i < BAYS; i++) {
    const a0 = i / BAYS * TAU, a1 = (i + 0.5) / BAYS * TAU, a2 = (i + 1) / BAYS * TAU, r = R - 0.14;
    const foot = (a) => [r * Math.sin(a), Y_HULL + 0.15, r * Math.cos(a)], head = [r * Math.sin(a1), HALF - 0.4, r * Math.cos(a1)];
    trim.rod(foot(a0), head, 0.11); trim.rod(foot(a2), head, 0.11);
  }

  // ── chines along the lower hull, a raceway, and the stub each fin turns on ──
  const around = (deg, r) => [r * Math.cos(deg * DEG), r * Math.sin(deg * DEG)];       // degrees from +X toward +Z
  for (const deg of [42, 138, 222, 318]) {
    const [x, z] = around(deg, R + 0.18);
    trim.box(x, -HALF + 13.5, z, 0.62, 23, 1.35, -deg * DEG);
    const [x2, z2] = around(deg, R + 0.1);
    trim.box(x2, -HALF + 26, z2, 0.4, 2.2, 0.95, -deg * DEG);
  }
  trim.box(-R - 0.08, 2, 0, 0.3, 58, 0.7);
  group.add(trim.mesh(plain, 'boosterTrim'));

  // ── three grid fins; the two over the arms carry the catch points ──
  const FIN_W = B.finWidth, FIN_L = B.finSpan, FIN_D = 0.95, FIN_Y = PIN + 1.45, ROOT = R + 0.75;
  const grid = merger();                                   // fin frame: x across, y through, z outboard from the root
  grid.box(-FIN_W / 2, 0, FIN_L / 2, 0.16, FIN_D, FIN_L); grid.box(FIN_W / 2, 0, FIN_L / 2, 0.16, FIN_D, FIN_L);
  grid.box(0, 0, 0, FIN_W, FIN_D, 0.22); grid.box(0, 0, FIN_L, FIN_W, FIN_D, 0.16);
  const PITCH = 0.74;                                      // diagonal vanes, clipped to the frame
  for (const s of [1, -1]) {
    for (let c = -FIN_W / 2 - FIN_L; c < FIN_W / 2 + FIN_L; c += PITCH * Math.SQRT2) {
      // the line x = c + s * z
      let z0 = 0, z1 = FIN_L;
      const lo = (-FIN_W / 2 - c) / s, hi = (FIN_W / 2 - c) / s;
      z0 = Math.max(z0, Math.min(lo, hi)); z1 = Math.min(z1, Math.max(lo, hi));
      if (z1 - z0 < 0.12) continue;
      const zm = (z0 + z1) / 2;
      grid.box(c + s * zm, 0, zm, 0.06, FIN_D * 0.94, (z1 - z0) * Math.SQRT2, s * Math.PI / 4);
    }
  }
  const finGeo = grid.mesh(finMat, 'fin').geometry;
  const fittings = merger();
  const fins = [[90, true], [270, true], [0, false]].map(([deg, carries]) => {
    const [ux, uz] = around(deg, 1);
    fittings.rod([ux * (R - 0.4), FIN_Y, uz * (R - 0.4)], [ux * (ROOT + 0.3), FIN_Y, uz * (ROOT + 0.3)], 0.62);
    fittings.box(ux * (R + 0.08), FIN_Y, uz * (R + 0.08), 0.4, 2.2, 2.4, -deg * DEG);
    if (carries) {                                         // underside exactly at PIN, over the rail (|z| 5.0 to 6.0)
      fittings.box(0, PIN + 0.4, uz * (R + 0.75), 1.0, 0.8, 1.9);
    }
    const pivot = new THREE.Group();
    pivot.position.set(ux * ROOT, FIN_Y, uz * ROOT);
    pivot.rotation.y = Math.PI / 2 - deg * DEG;            // fin frame +z points outboard
    const turn = new THREE.Group(), fin = new THREE.Mesh(finGeo, finMat);
    turn.add(fin); pivot.add(turn); group.add(pivot);
    return turn;
  });
  group.add(fittings.mesh(dark, 'boosterFittings'));

  // ── 33 engines: 3 in the centre, a ring of 10, a ring of 20 ──
  const NOZZLE_R = 0.6, BELL = 1.9;
  const ringOf = (n, r, off) => Array.from({ length: n }, (_, i) => { const a = (i / n + off) * TAU; return new THREE.Vector3(r * Math.cos(a), B.engineY, r * Math.sin(a)); });
  const engineAnchors = ringOf(3, 0.95, 0.5), midAnchors = ringOf(10, 2.42, 0.05), outer = ringOf(20, 3.86, 0);
  const all = [...engineAnchors, ...midAnchors, ...outer];
  const bellGeo = new THREE.LatheGeometry([[0.2, BELL], [0.32, 1.45], [0.45, 0.95], [0.54, 0.45], [NOZZLE_R, 0]].map((p) => new THREE.Vector2(p[0], p[1])), low ? 14 : 20);
  const bells = new THREE.InstancedMesh(bellGeo, bellMat, all.length); bells.name = 'boosterBells';
  all.forEach((v, i) => bells.setMatrixAt(i, M4.makeTranslation(v.x, v.y, v.z)));
  bells.computeBoundingSphere();
  group.add(bells);

  // hot throats of the 13 that relight
  const discGeo = new THREE.CircleGeometry(0.5, 16); discGeo.rotateX(Math.PI / 2);
  const discs = new THREE.InstancedMesh(discGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), 13);
  discs.name = 'boosterGlow';
  const hot = new THREE.Color();
  for (let i = 0; i < 13; i++) { const v = all[i]; discs.setMatrixAt(i, M4.makeTranslation(v.x, v.y + 0.6, v.z)); discs.setColorAt(i, hot.setRGB(0, 0, 0)); }
  discs.computeBoundingSphere();
  group.add(discs);
  const GLOW = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

  return {
    group, engineAnchors, midAnchors, nozzleRadius: NOZZLE_R,
    setFins(a) { for (let i = 0; i < 3; i++) fins[i].rotation.z = a[i]; },
    setGlow(centre, mid) {
      let changed = false;
      for (let i = 0; i < 13; i++) {
        const v = i < 3 ? centre[i] : mid[Math.floor((i - 3) / 3)];
        if (Math.abs(v - GLOW[i]) < 0.002) continue;
        GLOW[i] = v; changed = true;
        discs.setColorAt(i, hot.setRGB(18 * v + 0.01, 9.5 * v + 0.01, 5.5 * v + 0.01));
      }
      if (changed) discs.instanceColor.needsUpdate = true;
    },
  };
}
