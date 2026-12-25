// ─────────────────────────────────────────────────────────────────────────────
// 45_booster.js — the booster model (pure drawing; all motion comes from the host).
//
//   createBooster(ctx) -> { group, setFins(three angles), setGlow(centre3, middle10, outerLevel),
//                           engineAnchors, midAnchors, nozzleRadius }
//
// Local frame, as for the ship: origin at mid-length, +Y up the hull, engines at
// -Y. Two of the three grid fins lie along +Z and -Z, over the tower's arms, and
// carry the catch points; the third points to +X, away from the tower.
//
// Length, diameter and engine count are the published ones. Fins, truss, chines, skirt and engine rings follow
// measurements taken off photographs (docs/dimensions.md); the small fittings are by eye.
// ─────────────────────────────────────────────────────────────────────────────

function createBooster(ctx) {
  const B = C.BOOSTER, R = B.radius, HALF = B.length / 2, PIN = B.catchPinY;
  const low = ctx.quality.tier === 'low';
  const TAU = Math.PI * 2;
  const Y_HULL = B.hullTopY, RING_H = HALF - Y_HULL;       // the open hot-stage truss on top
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
    g.fillStyle = 'rgb(30,30,32)'; g.fillRect(0, 0, CIRC, 4.95);           // the painted aft skirt
    shade(4.95, 17, '34,29,26', 0.5);                        // soot drawn up from the engines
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
  const hullGeo = new THREE.CylinderGeometry(R, R, Y_HULL - B.skirtY, seg, 1, true);
  hullGeo.translate(0, (Y_HULL + B.skirtY) / 2, 0);
  {
    const uv = hullGeo.attributes.uv, p = hullGeo.attributes.position;
    for (let i = 0; i < uv.count; i++) uv.setY(i, (p.getY(i) + HALF) / (2 * HALF));
  }
  const hull = new THREE.Mesh(hullGeo, steel); hull.name = 'boosterHull';
  const domeGeo = new THREE.SphereGeometry(R - 0.02, seg, 14, 0, TAU, 0, Math.PI / 2);
  domeGeo.scale(1, 0.42, 1); domeGeo.translate(0, Y_HULL, 0);
  const dome = new THREE.Mesh(domeGeo, dark); dome.name = 'boosterDome';
  const floorGeo = new THREE.CircleGeometry(R, seg); floorGeo.rotateX(Math.PI / 2); floorGeo.translate(0, B.skirtY + 0.05, 0);
  group.add(hull, dome, new THREE.Mesh(floorGeo, bay));

  // ── hot-stage ring: struts between two hoops, the dome showing through ──
  const trim = merger();
  const hoop = (y, r, h, t) => { const g = new THREE.TorusGeometry(r, 1, 6, seg); g.rotateX(Math.PI / 2); g.scale(1, h, 1); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), d = Math.hypot(x, z), k = (r + (d - r) * t) / d; p.setX(i, x * k); p.setZ(i, z * k); } g.computeVertexNormals(); trim.put(g, 0, y, 0); };
  hoop(Y_HULL + 0.12, R - 0.05, 0.22, 0.16);
  hoop(HALF - 0.28, R - 0.12, 0.28, 0.24);
  const BAYS = 20, rs = R - 0.14, onRing = (a, y) => [rs * Math.cos(a), y, rs * Math.sin(a)];
  for (let i = 0; i < BAYS; i++) {                         // a bracket every 18 degrees; paired strut heads midway between
    const a = i / BAYS * TAU, m = a + 0.5 / BAYS * TAU, d = 0.045;
    trim.box(R * Math.cos(a), Y_HULL + 0.35, R * Math.sin(a), 0.3, 0.7, 0.32, -a);
    trim.rod(onRing(a, Y_HULL + 0.6), onRing(m - d, HALF - 0.4), 0.115);
    trim.rod(onRing(a + TAU / BAYS, Y_HULL + 0.6), onRing(m + d, HALF - 0.4), 0.115);
  }

  // ── chines on the lower hull and the raceway; degrees from +X (the third fin) toward +Z ──
  const around = (deg, r) => [r * Math.cos(deg * DEG), r * Math.sin(deg * DEG)];
  // a flat plate standing off the hull: outline in (radius, height), convex, extruded w metres across
  function plate(deg, w, outline) {
    const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p[0], p[1])));
    const g = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false });
    g.translate(0, 0, -w / 2); g.rotateY(-deg * DEG);
    if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
    trim.put(g, 0, 0, 0);
  }
  const FOOT = 4.95 - HALF, OUT = R + 1.35;
  for (const [deg, top] of [[160, 0.65], [200, 0.65], [59, -7.6], [301, -7.6]]) {      // the taller pair faces the tower
    plate(deg, 1.25, [[R - 0.1, FOOT], [OUT, FOOT + 1.2], [OUT, top - 4.2], [R - 0.1, top]]);
  }
  plate(180, 0.75, [[R - 0.1, 0], [R + 0.3, 0.6], [R + 0.3, Y_HULL - 0.8], [R - 0.1, Y_HULL - 0.3]]);
  group.add(trim.mesh(plain, 'boosterTrim'));

  // ── three grid fins; the two over the arms carry the catch pins ──
  // Each is an octagon: corners cut at 45 degrees, tapering at the root to a narrow neck on the bearing.
  const FIN_W = B.finWidth, FIN_L = B.finSpan, FIN_D = B.finDepth, FIN_Y = B.finY, ROOT = R + 0.2;
  const NECK = 0.6, CUT = 0.75, TAPER = FIN_W / 2 - NECK;                  // half width at the root; outer corner cut; root taper
  const halfW = (z) => Math.min(FIN_W / 2, NECK + z, FIN_W / 2 - CUT + (FIN_L - z));
  const grid = merger();                                   // fin frame: x across, y through, z outboard from the root
  const wall = (x0, z0, x1, z1, th) => grid.box((x0 + x1) / 2, 0, (z0 + z1) / 2, th, FIN_D, Math.hypot(x1 - x0, z1 - z0) + th * 0.5, Math.atan2(x1 - x0, z1 - z0));
  for (const s of [1, -1]) {
    wall(s * NECK, 0, s * FIN_W / 2, TAPER, 0.1);
    wall(s * FIN_W / 2, TAPER, s * FIN_W / 2, FIN_L - CUT, 0.1);
    wall(s * FIN_W / 2, FIN_L - CUT, s * (FIN_W / 2 - CUT), FIN_L, 0.1);
    wall(s * NECK, 0, 0, TAPER, 0.12);                     // the solid triangle that takes the shaft
  }
  wall(-NECK, 0, NECK, 0, 0.2); wall(-FIN_W / 2 + CUT, FIN_L, FIN_W / 2 - CUT, FIN_L, 0.1); wall(-FIN_W / 2, TAPER, FIN_W / 2, TAPER, 0.1);
  grid.box(0, 0, TAPER * 0.3, NECK * 1.3, FIN_D * 0.7, TAPER * 0.6);
  const PITCH = 0.31;                                      // diagonal vanes, clipped to the outline
  for (const s of [1, -1]) {
    for (let c = -FIN_W / 2 - FIN_L; c < FIN_W / 2 + FIN_L; c += PITCH * Math.SQRT2) {
      let z0 = NaN, z1 = NaN;                              // the stretch of x = c + s z that lies inside
      for (let z = 0.02; z <= FIN_L; z += 0.02) if (Math.abs(c + s * z) <= halfW(z)) { if (z0 !== z0) z0 = z; z1 = z; }
      if (!(z1 - z0 > 0.12)) continue;
      const zm = (z0 + z1) / 2;
      grid.box(c + s * zm, 0, zm, 0.035, FIN_D * 0.9, (z1 - z0) * Math.SQRT2, s * Math.PI / 4);
    }
  }
  const finGeo = grid.mesh(finMat, 'fin').geometry;
  const fittings = merger();
  const fins = [[90, true], [270, true], [0, false]].map(([deg, carries]) => {
    const [ux, uz] = around(deg, 1);
    fittings.rod([ux * (R - 0.3), FIN_Y, uz * (R - 0.3)], [ux * (R + 0.18), FIN_Y, uz * (R + 0.18)], 0.6);
    fittings.box(ux * (R - 0.02), FIN_Y, uz * (R - 0.02), 0.2, 1.7, 1.7, -deg * DEG);
    if (carries) {                                         // underside exactly at PIN, over the rail (|z| 5.0 to 6.6)
      const top = FIN_Y - FIN_D / 2;
      fittings.box(0, (PIN + top) / 2, uz * (R + 1.0), 1.0, top - PIN, 1.5);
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
  const NOZZLE_R = 0.65, BELL = 2.8;
  const ringOf = (n, r, off, drop) => Array.from({ length: n }, (_, i) => { const a = (i / n + off) * TAU; return new THREE.Vector3(r * Math.cos(a), B.engineY - drop, r * Math.sin(a)); });
  const engineAnchors = ringOf(3, 1.1, 0.5, 0.45), midAnchors = ringOf(10, 2.5, 0.05, 0.2), outer = ringOf(20, 4.3, 0.025, 0);
  const all = [...engineAnchors, ...midAnchors, ...outer];
  const bellGeo = new THREE.LatheGeometry([[0.3, BELL], [0.3, 1.75], [0.17, 1.6], [0.34, 1.2], [0.5, 0.7], [0.6, 0.3], [NOZZLE_R, 0]].map((p) => new THREE.Vector2(p[0], p[1])), low ? 14 : 20);
  const bells = new THREE.InstancedMesh(bellGeo, bellMat, all.length); bells.name = 'boosterBells';
  all.forEach((v, i) => bells.setMatrixAt(i, M4.makeTranslation(v.x, v.y, v.z)));
  bells.computeBoundingSphere();
  group.add(bells);

  // hot throats
  const discGeo = new THREE.CircleGeometry(0.5, 16); discGeo.rotateX(Math.PI / 2);
  const discs = new THREE.InstancedMesh(discGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), all.length);
  discs.name = 'boosterGlow';
  const hot = new THREE.Color();
  for (let i = 0; i < all.length; i++) { const v = all[i]; discs.setMatrixAt(i, M4.makeTranslation(v.x, v.y + 0.6, v.z)); discs.setColorAt(i, hot.setRGB(0, 0, 0)); }
  discs.computeBoundingSphere();
  group.add(discs);
  const GLOW = all.map(() => 0);

  return {
    group, engineAnchors, midAnchors, outerAnchors: outer, nozzleRadius: NOZZLE_R,
    setFins(a) { for (let i = 0; i < 3; i++) fins[i].rotation.z = a[i]; },
    setGlow(centre, mid, outerLevel) {
      let changed = false; const k = outerLevel ? 0.2 : 1;                        // 33 throats side by side would bloom into one white disc
      for (let i = 0; i < all.length; i++) {
        const v = k * (i < 3 ? centre[i] : i < 13 ? mid[i - 3] : outerLevel || 0);
        if (Math.abs(v - GLOW[i]) < 0.002) continue;
        GLOW[i] = v; changed = true;
        discs.setColorAt(i, hot.setRGB(18 * v + 0.01, (outerLevel ? 12.5 : 9.5) * v + 0.01, 5.5 * v + 0.01));
      }
      if (changed) discs.instanceColor.needsUpdate = true;
    },
  };
}
