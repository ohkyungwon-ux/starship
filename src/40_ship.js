// ─────────────────────────────────────────────────────────────────────────────
// 40_ship.js — the vehicle model (pure drawing; all motion comes from the host).
//
//   createShip(ctx, opts) -> { group, setFlaps(fwd, aft), setGlow(throttle3), engineAnchors, nozzleRadius }
//
// Local frame: origin at mid-length, +Y toward the nose tip (y = +25), -Y toward
// the engines (hull ends at y = -25), +X = windward side (black tiles), -X =
// leeward side (bare steel), flaps on +Z and -Z.
//
// Full model: 14 draw calls, about 17k triangles (hull steel, hull tiles, one
// merged "parts" mesh, 4 flaps x 2, 3 nozzle-glow liners).
// opts.lite === true builds a 4-draw-call, about 2.9k-triangle copy (hull steel,
// hull tiles, engines/pins/fairings, flaps posed on the CPU) for the static
// multi-exposure "ghosts". Geometries, textures and the three shared materials
// live in ctx.cache.ship and are built once. Everything is static geometry: the
// only things that ever change are the four flap fold angles and three glow
// intensities, both set directly from the host's animation pose.
// ─────────────────────────────────────────────────────────────────────────────

function createShip(ctx, opts) {
  const THREE = ctx.THREE;
  const C = ctx.C;
  const lite = !!(opts && opts.lite === true);
  const lowTier = !!(ctx.quality && ctx.quality.tier === 'low');
  const K = ctx.cache.ship || (ctx.cache.ship = {});

  // ── dimensions ─────────────────────────────────────────────────────────────
  const TAU = Math.PI * 2;
  const R = C.SHIP.radius;                       // 4.5
  const HALF = C.SHIP.length * 0.5;              // 26.05
  const Y_SHOULDER = HALF - 17.0;                // barrel / nose junction: the nose keeps its 17 m, the barrel takes up the length
  const NY = Y_SHOULDER - 8.0, TY = 25.0 - HALF; // shifts for details authored on a 50 m hull: nose-end ones move up, tail-end ones down
  const FLAP_K = C.SHIP.flapSpan / 5.0;          // flaps were authored 5 m deep; scaled to the published span
  const NOSE_L = HALF - Y_SHOULDER;              // 17
  const TIP_R = 0.6;                             // radius of the blunted tip
  // spherically blunted tangent ogive: ogive radius RHO, tip sphere centred CAP_C above the shoulder
  const RHO = (((NOSE_L - TIP_R) * (NOSE_L - TIP_R)) / (R - TIP_R) + R + TIP_R) * 0.5;
  const CAP_C = NOSE_L - TIP_R;
  const TH_T = Math.asin(CAP_C / (RHO - TIP_R)); // ogive angle at the tangent point
  const PSI_T = Math.PI * 0.5 - TH_T;            // polar angle of the tangent point on the tip sphere
  const S_BARREL = Y_SHOULDER + HALF;            // arc length of the barrel
  const S_TOTAL = S_BARREL + RHO * TH_T + TIP_R * PSI_T;   // arc length engine end -> tip
  const PHI_T0 = -6 * Math.PI / 180;             // tile sector (LatheGeometry phi: 0 = +Z, PI/2 = +X)
  const PHI_T1 = 186 * Math.PI / 180;
  const LU_TILE = R * (PHI_T1 - PHI_T0);         // metres around, tile sector (u 0..1)
  const LU_STEEL = R * (TAU - (PHI_T1 - PHI_T0));// metres around, steel sector (u 0..1)
  const WELD0 = 0.6, WELD_N = Math.round((S_BARREL - WELD0) / 1.8), WELD_DS = (S_BARREL - WELD0) / WELD_N;   // weld rings: s = WELD0 + k * WELD_DS (ring WELD_N lands on the shoulder)
  const STEEL_ROUGH = 0.64, TILE_ROUGH = 0.9;    // material.roughness; the maps hold roughness / this
  const PIN_Y = C.SHIP.catchPinY;
  const ENGINE_Y = C.SHIP.engineY;
  const NOZZLE_R = 0.65, C_LEN = 1.7, C_RING = 0.95;          // centre engines
  const O_R = 1.2, O_LEN = 2.6, O_RING = 2.9, O_EXIT_Y = -HALF - 0.9;   // outer bells
  const LIP = 0.4, LIP_W = 0.09;                 // short skirt lip below the bay disc
  const GLOW_MAX = 25;
  // Clocking checked against photographs of the vehicle's aft end (angles from +X, the tiled belly, toward +Z):
  // the lone centre engine is on the back (-X) side, the centre pair toward the belly;
  // one outer bell sits on the belly centreline, the other two toward the back.
  const ENG_C = [180, 300, 60].map((d) => [C_RING * Math.cos(d * Math.PI / 180), C_RING * Math.sin(d * Math.PI / 180)]);   // [x, z]
  const ENG_O = [0, 120, 240].map((d) => [O_RING * Math.cos(d * Math.PI / 180), O_RING * Math.sin(d * Math.PI / 180)]);
  // palette slots (8 x 4 texel palette texture; u picks the slot, v an optional gradient)
  const P_STEEL = 0, P_TILE = 1, P_DARK = 2, P_BELL = 3, P_BAY = 4, P_BELL_IN = 5, P_STEEL2 = 6, P_SKIRT = 7;
  const palU = (idx) => (idx + 0.5) / 8;

  const cl01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);
  const noseR = (y) => {                          // hull radius at local y
    const s = y - Y_SHOULDER;
    if (s <= 0) return R;
    if (s <= RHO * Math.sin(TH_T)) return R - RHO + Math.sqrt(RHO * RHO - s * s);
    const d = s - CAP_C;
    return Math.sqrt(Math.max(0, TIP_R * TIP_R - d * d));
  };
  const arcOfY = (y) => (y <= Y_SHOULDER ? y + HALF : S_BARREL + RHO * Math.asin(Math.min(1, (y - Y_SHOULDER) / RHO)));

  // ── deterministic value noise (texture synthesis only) ─────────────────────
  const hash2 = (ix, iy) => {
    let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const vnoise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  const fbm = (x, y, oct) => {
    let s = 0, a = 0.5, n = 0;
    for (let o = 0; o < oct; o++) { s += a * vnoise(x, y); n += a; x = x * 2.03 + 17.3; y = y * 2.03 + 9.1; a *= 0.5; }
    return s / n;
  };

  // ── tiny mesh builder (no BufferGeometryUtils in core) ─────────────────────
  const newB = () => ({ p: [], n: [], t: [], i: [] });
  const vtx = (b, x, y, z, nx, ny, nz, u, v) => { b.p.push(x, y, z); b.n.push(nx, ny, nz); b.t.push(u, v); return b.p.length / 3 - 1; };
  // adds a triangle wound so that its face normal agrees with its vertex normals; drops degenerate ones
  const tri = (b, i0, i1, i2) => {
    const p = b.p, n = b.n, a = i0 * 3, c = i1 * 3, d = i2 * 3;
    const ax = p[c] - p[a], ay = p[c + 1] - p[a + 1], az = p[c + 2] - p[a + 2];
    const bx = p[d] - p[a], by = p[d + 1] - p[a + 1], bz = p[d + 2] - p[a + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) return;
    const dot = cx * (n[a] + n[c] + n[d]) + cy * (n[a + 1] + n[c + 1] + n[d + 1]) + cz * (n[a + 2] + n[c + 2] + n[d + 2]);
    if (dot >= 0) b.i.push(i0, i1, i2); else b.i.push(i0, i2, i1);
  };
  const toGeo = (b) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.t, 2));
    g.setIndex(b.i);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  };
  // smooth normals for a profile [[r, h], ...], pointing away from the axis -> [[r, h, nr, nh], ...]
  const withNormals = (pts) => pts.map((p, k) => {
    const a = pts[Math.max(0, k - 1)], c = pts[Math.min(pts.length - 1, k + 1)];
    let nr = c[1] - a[1], nh = -(c[0] - a[0]);
    if (nr < 0) { nr = -nr; nh = -nh; }
    const l = Math.hypot(nr, nh) || 1;
    return [p[0], p[1], nr / l, nh / l];
  });
  // surface of revolution about a +Y axis through o.at; phi as in LatheGeometry (0 = +Z, PI/2 = +X)
  const revolve = (b, o) => {
    const prof = o.prof, n = prof.length, segs = o.segs;
    const phi0 = o.phi0 === undefined ? 0 : o.phi0, phi1 = o.phi1 === undefined ? TAU : o.phi1;
    const ox = o.at ? o.at[0] : 0, oz = o.at ? o.at[1] : 0;
    const u = o.uv ? 0 : palU(o.pal), v0 = o.v0 === undefined ? 0.5 : o.v0, v1 = o.v1 === undefined ? v0 : o.v1;
    const base = b.p.length / 3;
    for (let i = 0; i <= segs; i++) {
      const phi = phi0 + (phi1 - phi0) * i / segs, sn = Math.sin(phi), cs = Math.cos(phi);
      for (let j = 0; j < n; j++) {
        const q = prof[j];
        vtx(b, ox + q[0] * sn, q[1], oz + q[0] * cs, q[2] * sn, q[3], q[2] * cs,
          o.uv ? o.uv[j][0] : u, o.uv ? o.uv[j][1] : v0 + (v1 - v0) * (n > 1 ? j / (n - 1) : 0));
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < n - 1; j++) {
      const a = base + i * n + j, c = a + n;
      tri(b, a, c, a + 1); tri(b, c, c + 1, a + 1);
    }
  };
  // tube of varying radius along a path [[y, z], ...] lying in the plane x = 0 (hinge fairings)
  const sweep = (b, path, rad, segs, phi0, phi1, pal) => {
    const n = path.length, base = b.p.length / 3, u = palU(pal), m = segs + 1;
    for (let k = 0; k < n; k++) {
      const ka = Math.max(0, k - 1), kc = Math.min(n - 1, k + 1);
      let ty = path[kc][0] - path[ka][0], tz = path[kc][1] - path[ka][1];
      const tl = Math.hypot(ty, tz) || 1; ty /= tl; tz /= tl;
      const dr = (rad[kc] - rad[ka]) / tl;         // radius slope along the path
      for (let i = 0; i <= segs; i++) {
        const phi = phi0 + (phi1 - phi0) * i / segs, cs = Math.cos(phi), sn = Math.sin(phi);
        const nx = cs, ny = sn * tz - dr * ty, nz = -sn * ty - dr * tz, nl = Math.hypot(nx, ny, nz) || 1;
        vtx(b, rad[k] * cs, path[k][0] + rad[k] * sn * tz, path[k][1] - rad[k] * sn * ty, nx / nl, ny / nl, nz / nl, u, 0.5);
      }
    }
    for (let k = 0; k < n - 1; k++) for (let i = 0; i < segs; i++) {
      const a = base + k * m + i, c = a + m;
      tri(b, a, c, a + 1); tri(b, c, c + 1, a + 1);
    }
  };
  // flat-shaded convex solid lofted through polygon loops [[x, y, z], ...] (same point count), capped at both ends
  const loft = (b, loops, pal) => {
    let cx = 0, cy = 0, cz = 0, cnt = 0;
    for (const L of loops) for (const P of L) { cx += P[0]; cy += P[1]; cz += P[2]; cnt++; }
    cx /= cnt; cy /= cnt; cz /= cnt;
    const u = palU(pal);
    const face = (pts) => {
      let nx = 0, ny = 0, nz = 0, mx = 0, my = 0, mz = 0;
      for (let k = 0; k < pts.length; k++) {
        const P = pts[k], Q = pts[(k + 1) % pts.length];
        nx += (P[1] - Q[1]) * (P[2] + Q[2]); ny += (P[2] - Q[2]) * (P[0] + Q[0]); nz += (P[0] - Q[0]) * (P[1] + Q[1]);
        mx += P[0]; my += P[1]; mz += P[2];
      }
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-9) return;
      nx /= l; ny /= l; nz /= l; mx /= pts.length; my /= pts.length; mz /= pts.length;
      if (nx * (mx - cx) + ny * (my - cy) + nz * (mz - cz) < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const ids = pts.map((P) => vtx(b, P[0], P[1], P[2], nx, ny, nz, u, 0.5));
      for (let k = 1; k < ids.length - 1; k++) tri(b, ids[0], ids[k], ids[k + 1]);
    };
    for (let l = 0; l < loops.length - 1; l++) {
      const A = loops[l], B = loops[l + 1], m = A.length;
      for (let k = 0; k < m; k++) face([A[k], A[(k + 1) % m], B[(k + 1) % m], B[k]]);
    }
    face(loops[0]); face(loops[loops.length - 1]);
  };

  // ── hull: barrel + blunted tangent ogive, as two LatheGeometry sectors ─────
  // profile rows: { r, y, nr, ny (analytic normal), s (arc length from the engine end) }
  const hullProfile = (nBarrel, nOgive, nCap) => {
    const P = [];
    for (let k = 0; k <= nBarrel; k++) { const y = -HALF + S_BARREL * k / nBarrel; P.push({ r: R, y, nr: 1, ny: 0, s: y + HALF }); }
    for (let k = 1; k <= nOgive; k++) {
      const th = TH_T * k / nOgive;
      P.push({ r: R - RHO + RHO * Math.cos(th), y: Y_SHOULDER + RHO * Math.sin(th), nr: Math.cos(th), ny: Math.sin(th), s: S_BARREL + RHO * th });
    }
    for (let k = 1; k <= nCap; k++) {
      const ps = PSI_T * (1 - k / nCap);
      P.push({ r: k === nCap ? 0 : TIP_R * Math.sin(ps), y: Y_SHOULDER + CAP_C + TIP_R * Math.cos(ps), nr: Math.sin(ps), ny: Math.cos(ps), s: S_TOTAL - TIP_R * ps });
    }
    return P;
  };
  // The lathe supplies the topology; positions, normals and UVs are rewritten analytically so that the
  // two sectors share bit-identical edge vertices (eA / eB = [sin, cos] of the shared edge angles),
  // normals are exact, and uv = (fraction around the sector, arc length / S_TOTAL).
  const hullSector = (prof, segs, phiA, phiB, eA, eB) => {
    const geo = new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p.r, p.y)), segs, phiA, phiB - phiA);
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv, n = prof.length;
    for (let i = 0; i <= segs; i++) {
      const phi = phiA + (phiB - phiA) * i / segs;
      const sn = i === 0 ? eA[0] : (i === segs ? eB[0] : Math.sin(phi));
      const cs = i === 0 ? eA[1] : (i === segs ? eB[1] : Math.cos(phi));
      for (let j = 0; j < n; j++) {
        const p = prof[j], k = i * n + j;
        pos.setXYZ(k, p.r * sn, p.y, p.r * cs);
        nor.setXYZ(k, p.nr * sn, p.ny, p.nr * cs);
        uv.setXY(k, i / segs, p.s / S_TOTAL);
      }
    }
    pos.needsUpdate = true; nor.needsUpdate = true; uv.needsUpdate = true;
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    return geo;
  };
  const buildHull = (segTile, segSteel, nBarrel, nOgive, nCap) => {
    const prof = hullProfile(nBarrel, nOgive, nCap);
    const e0 = [Math.sin(PHI_T0), Math.cos(PHI_T0)], e1 = [Math.sin(PHI_T1), Math.cos(PHI_T1)];
    return {
      tile: hullSector(prof, segTile, PHI_T0, PHI_T1, e0, e1),
      steel: hullSector(prof, segSteel, PHI_T1, PHI_T0 + TAU, e1, e0),
    };
  };

  // ── flaps ──────────────────────────────────────────────────────────────────
  // A flap is authored in its hinge frame: x = plate normal (+ = windward), y = p along the hinge line,
  // z = q outboard. The hinge frame sits at (0, hinge[0], hinge[1]) rotated about X by -cant; folding is
  // a rotation about the frame's Y axis. The -Z flaps are exact mirror images.
  const YF0 = 12.5 + NY, YF1 = 22.0 + NY;                   // forward hinge line, root to tip
  const zA = noseR(YF0) - 0.02, zB = noseR(YF1) - 0.02;
  const CANT = Math.atan2(zA - zB, YF1 - YF0);              // forward hinge follows the nose (about 14.6 deg)
  const cC = Math.cos(CANT), sC = Math.sin(CANT);
  const toLocal = (z, y) => [-(z - zA) * sC + (y - YF0) * cC, (z - zA) * cC + (y - YF0) * sC];   // upright (z, y) -> [p, q]
  const FWD = {
    fwd: true, hinge: [YF0, zA], cant: CANT,
    // trailing edge square to the body, tip nearly parallel to it, swept leading edge
    pts: [toLocal(zA - 0.35, YF0), toLocal(zA + 4.5 * FLAP_K, YF0), toLocal(zA + 4.05 * FLAP_K, YF0 + 5.1), toLocal(zB - 0.30, YF1)],
    rad: [0, 0.8, 1.5, 0], t0: 0.45, t1: 0.30, span: 4.8 * FLAP_K, bevel: 0.17,
    uvTile: (p, q) => [0.30 + q / LU_TILE, 0.52 + p / S_TOTAL],
    uvSteel: (p, q) => [0.56 + (q + 0.35) / LU_STEEL, 0.50 + p / S_TOTAL],
  };
  const AFT = {
    fwd: false, hinge: [-24.5 + TY, R], cant: 0,
    pts: [[0.0, -0.3], [0.45, 5.0 * FLAP_K], [8.95, 5.0 * FLAP_K], [13.0, -0.3]],
    rad: [0, 1.0, 1.7, 0], t0: 0.45, t1: 0.30, span: 5.0 * FLAP_K, bevel: 0.17,
    uvTile: (p, q) => [0.30 + q / LU_TILE, 0.20 + p / S_TOTAL],
    uvSteel: (p, q) => [0.06 + (q + 0.3) / LU_STEEL, 0.20 + p / S_TOTAL],
  };
  // polygon with filleted corners -> [[p, q], ...]
  const roundPoly = (pts, rad, seg) => {
    const out = [], n = pts.length;
    for (let k = 0; k < n; k++) {
      const P = pts[k], A = pts[(k + n - 1) % n], B = pts[(k + 1) % n], r = rad[k];
      if (!(r > 0)) { out.push([P[0], P[1]]); continue; }
      let ux = A[0] - P[0], uy = A[1] - P[1]; const la = Math.hypot(ux, uy); ux /= la; uy /= la;
      let vx = B[0] - P[0], vy = B[1] - P[1]; const lb = Math.hypot(vx, vy); vx /= lb; vy /= lb;
      const half = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))) * 0.5, tn = Math.tan(half);
      const t = Math.min(r / tn, la * 0.45, lb * 0.45), rr = t * tn;
      let bx = ux + vx, by = uy + vy; const lbis = Math.hypot(bx, by) || 1; bx /= lbis; by /= lbis;
      const cd = rr / Math.sin(half), cx = P[0] + bx * cd, cy = P[1] + by * cd;
      const a0 = Math.atan2(P[1] + uy * t - cy, P[0] + ux * t - cx);
      let da = Math.atan2(P[1] + vy * t - cy, P[0] + vx * t - cx) - a0;
      while (da > Math.PI) da -= TAU;
      while (da < -Math.PI) da += TAU;
      for (let s = 0; s <= seg; s++) { const a = a0 + da * s / seg; out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
    }
    return out;
  };
  // Thin plate with a softly rounded (chamfered, smooth-shaded) rim. Windward face + rim are emitted
  // first (indices [0, split)), the leeward face after it. uvTile / uvSteel map (p, q) to texture space.
  const flapPlate = (def, arcSeg, uvTile, uvSteel) => {
    const O = roundPoly(def.pts, def.rad, arcSeg), n = O.length;
    let area = 0, gp = 0, gq = 0;
    for (let k = 0; k < n; k++) { const A = O[k], B = O[(k + 1) % n]; area += A[0] * B[1] - B[0] * A[1]; gp += A[0]; gq += A[1]; }
    gp /= n; gq /= n;
    const sg = area > 0 ? 1 : -1;
    const N = [], I = [];
    for (let k = 0; k < n; k++) {
      const A = O[(k + n - 1) % n], P = O[k], B = O[(k + 1) % n];
      const e1p = P[0] - A[0], e1q = P[1] - A[1], e2p = B[0] - P[0], e2q = B[1] - P[1];
      const l1 = Math.hypot(e1p, e1q) || 1, l2 = Math.hypot(e2p, e2q) || 1;
      let np = sg * (e1q / l1 + e2q / l2), nq = -sg * (e1p / l1 + e2p / l2);   // outward, in the plate plane
      const nl = Math.hypot(np, nq) || 1; np /= nl; nq /= nl;
      const cosHalf = Math.max(0.5, sg * (np * e1q - nq * e1p) / l1);
      N.push([np, nq]);
      I.push([P[0] - np * def.bevel / cosHalf, P[1] - nq * def.bevel / cosHalf]);
    }
    const hx = (q) => 0.5 * (def.t0 + (def.t1 - def.t0) * cl01(q / def.span));
    const b = newB();
    let w = uvTile(gp, gq);
    const cW = vtx(b, hx(gq), gp, gq, 1, 0, 0, w[0], w[1]);
    const rW = I.map((P) => { const t = uvTile(P[0], P[1]); return vtx(b, hx(P[1]), P[0], P[1], 1, 0, 0, t[0], t[1]); });
    for (let k = 0; k < n; k++) tri(b, cW, rW[k], rW[(k + 1) % n]);
    const eW = [], eM = [], eL = [], kx = 1 / Math.hypot(1, 0.45);
    for (let k = 0; k < n; k++) {
      const P = I[k], Q = O[k], nn = N[k], w1 = uvTile(P[0], P[1]), w2 = uvTile(Q[0], Q[1]);
      eW.push(vtx(b, hx(P[1]), P[0], P[1], kx, 0.45 * kx * nn[0], 0.45 * kx * nn[1], w1[0], w1[1]));
      eM.push(vtx(b, 0, Q[0], Q[1], 0, nn[0], nn[1], w2[0], w2[1]));
      eL.push(vtx(b, -hx(P[1]), P[0], P[1], -kx, 0.45 * kx * nn[0], 0.45 * kx * nn[1], w1[0], w1[1]));
    }
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      tri(b, eW[k], eW[k1], eM[k1]); tri(b, eW[k], eM[k1], eM[k]);
      tri(b, eM[k], eM[k1], eL[k1]); tri(b, eM[k], eL[k1], eL[k]);
    }
    const split = b.i.length;
    w = uvSteel(gp, gq);
    const cL = vtx(b, -hx(gq), gp, gq, -1, 0, 0, w[0], w[1]);
    const rL = I.map((P) => { const t = uvSteel(P[0], P[1]); return vtx(b, -hx(P[1]), P[0], P[1], -1, 0, 0, t[0], t[1]); });
    for (let k = 0; k < n; k++) tri(b, cL, rL[k], rL[(k + 1) % n]);
    return { b, split };
  };

  // full model: two geometries sharing one set of vertex buffers (tile part: windward face + rim; steel part: leeward face)
  const flapGeometry = (def, arcSeg) => {
    const f = flapPlate(def, arcSeg, def.uvTile, def.uvSteel), tile = toGeo(f.b), steel = new THREE.BufferGeometry();
    steel.setAttribute('position', tile.attributes.position);
    steel.setAttribute('normal', tile.attributes.normal);
    steel.setAttribute('uv', tile.attributes.uv);
    tile.setIndex(f.b.i.slice(0, f.split));
    steel.setIndex(f.b.i.slice(f.split));
    steel.computeBoundingSphere();
    steel.computeBoundingBox();
    return { tile, steel };
  };
  // lite model: all four flaps in one palette-textured buffer, kept in hinge space and posed on the CPU
  const buildLiteFlaps = () => {
    const b = newB(), parts = [];
    const uT = () => [palU(P_TILE), 0.5], uS = () => [palU(P_STEEL), 0.5];
    for (const spec of [[FWD, 1], [FWD, -1], [AFT, 1], [AFT, -1]]) {
      const f = flapPlate(spec[0], 3, uT, uS), fb = f.b, start = b.p.length / 3;
      for (let k = 0; k < fb.p.length; k++) { b.p.push(fb.p[k]); b.n.push(fb.n[k]); }
      for (let k = 0; k < fb.t.length; k++) b.t.push(fb.t[k]);
      for (let k = 0; k < fb.i.length; k += 3) {
        if (spec[1] > 0) b.i.push(start + fb.i[k], start + fb.i[k + 1], start + fb.i[k + 2]);
        else b.i.push(start + fb.i[k], start + fb.i[k + 2], start + fb.i[k + 1]);   // mirrored copy: flip winding
      }
      parts.push({ def: spec[0], mz: spec[1], start, count: fb.p.length / 3 });
    }
    return {
      p: new Float32Array(b.p), n: new Float32Array(b.n), parts,
      uv: new THREE.Float32BufferAttribute(b.t, 2),
      index: new THREE.BufferAttribute(new Uint16Array(b.i), 1),
    };
  };

  // ── engines, skirt lip, bay, lift pins, hinge fairings, leeward details ────
  // Everything here shares the palette material and is merged into one mesh.
  const bellR = (rE, t) => rE * (0.30 + 0.70 * (1.6 * t - 0.6 * t * t));        // t: 0 throat end .. 1 exit
  const bellRin = (rE, t) => bellR(rE, t) - 0.03 * Math.min(1, (1 - t) * 6);    // inner wall, knife-edged lip
  const bellWall = (rE, len, yExit, t0, rows, inner) => {
    const pts = [];
    for (let k = 0; k <= rows; k++) { const t = t0 + (1 - t0) * k / rows; pts.push([inner ? bellRin(rE, t) : bellR(rE, t), yExit + len * (1 - t)]); }
    const wn = withNormals(pts);
    return inner ? wn.map((q) => [q[0], q[1], -q[2], -q[3]]) : wn;
  };
  const tDc = (ENGINE_Y + C_LEN + HALF) / C_LEN;   // bell parameter where a centre bell crosses the bay disc
  const tDo = (O_EXIT_Y + O_LEN + HALF) / O_LEN;   // same for the outer bells
  const buildStatic = (full, segTile, segSteel) => {
    const b = newB(), yL = -HALF - LIP, RI = R - LIP_W;
    // Every ring of the tail closure is revolved over the hull's own two sectors, so that the lip, its rim,
    // its inside and the bay disc all share the hull's vertices. (Circles with any other segment count leave
    // hairline cracks between them, and with back-face culling a crack shows the sky right through the hull.)
    const sectors = [[segTile, PHI_T0, PHI_T1], [segSteel, PHI_T1, PHI_T0 + TAU]];      // [segments, phi0, phi1]: tile side, steel side
    const rings = (prof, palTile, palSteel) => {
      sectors.forEach((s, k) => revolve(b, { prof, segs: s[0], phi0: s[1], phi1: s[2], pal: k === 0 ? palTile : palSteel }));
    };
    // short skirt lip continuing the hull below the bay disc (the steel side carries on the hull's soot); dark rim and inside
    rings([[R, -HALF, 1, 0], [R, yL, 1, 0]], P_TILE, P_SKIRT);
    rings([[R, yL, 0, -1], [RI, yL, 0, -1]], P_DARK, P_DARK);
    rings([[RI, yL, -1, 0], [RI, -HALF, -1, 0]], P_BAY, P_BAY);
    // dark disc closing the engine bay at y = -25 (full model: with holes where the six bells pass through)
    let holed = false;
    if (full) {
      try {
        const ring = (cx, cz, r, n) => { const a = []; for (let k = 0; k < n; k++) { const t = TAU * k / n; a.push(new THREE.Vector2(cx + r * Math.cos(t), cz + r * Math.sin(t))); } return a; };
        const edge = [];                             // outer contour = the top ring of the lip's inside, vertex for vertex
        for (const s of sectors) for (let i = 0; i < s[0]; i++) { const phi = s[1] + (s[2] - s[1]) * i / s[0]; edge.push(new THREE.Vector2(RI * Math.sin(phi), RI * Math.cos(phi))); }
        const shape = new THREE.Shape(edge);
        for (const e of ENG_C) shape.holes.push(new THREE.Path(ring(e[0], e[1], bellR(NOZZLE_R, tDc) - 0.012, 20)));
        for (const e of ENG_O) shape.holes.push(new THREE.Path(ring(e[0], e[1], bellR(O_R, tDo) - 0.012, 28)));
        const sg = new THREE.ShapeGeometry(shape);
        const sp = sg.attributes.position, si = sg.index;
        if (si && si.count >= 3) {
          const base = b.p.length / 3;
          for (let k = 0; k < sp.count; k++) vtx(b, sp.getX(k), -HALF, sp.getY(k), 0, -1, 0, palU(P_BAY), 0.5);
          for (let k = 0; k < si.count; k += 3) tri(b, base + si.getX(k), base + si.getX(k + 1), base + si.getX(k + 2));
          holed = true;
        }
        sg.dispose();
      } catch (err) { holed = false; console.warn('[ship] bay disc triangulation skipped:', err); }
    }
    // lite model (or if the triangulation above ever fails): a plain disc; the bells then simply stand on it
    if (!holed) rings([[0, -HALF, 0, -1], [RI, -HALF, 0, -1]], P_BAY, P_BAY);
    // three centre bells (their glowing liners are separate meshes on the full model) and three outer bells.
    // The lite bells have no inner wall, so each is closed by a dark cap flush with its exit ring: a cap set
    // back inside the bell would leave the single-sided wall visible from within, i.e. culled, i.e. a hole.
    const cRows = full ? 8 : 2, cSeg = full ? 24 : 10, oRows = full ? 8 : 2, oSeg = full ? 32 : 12;
    const cap = (wall, segs, e) => { const q = wall[wall.length - 1]; revolve(b, { prof: [[0, q[1], 0, -1], [q[0], q[1], 0, -1]], segs, at: e, pal: P_BELL_IN }); };
    for (const e of ENG_C) {
      const wall = bellWall(NOZZLE_R, C_LEN, ENGINE_Y, tDc - 0.05, cRows, false);
      revolve(b, { prof: wall, segs: cSeg, at: e, pal: P_BELL, v0: 0.2, v1: 0.875 });
      if (!full) cap(wall, cSeg, e);
    }
    for (const e of ENG_O) {
      const wall = bellWall(O_R, O_LEN, O_EXIT_Y, tDo - 0.04, oRows, false);
      revolve(b, { prof: wall, segs: oSeg, at: e, pal: P_BELL, v0: 0.3, v1: 0.875 });
      if (full) {
        revolve(b, { prof: bellWall(O_R, O_LEN, O_EXIT_Y, 0, 10, true), segs: oSeg, at: e, pal: P_BELL_IN });
        revolve(b, { prof: [[0, O_EXIT_Y + O_LEN, 0, -1], [bellRin(O_R, 0), O_EXIT_Y + O_LEN, 0, -1]], segs: oSeg, at: e, pal: P_BELL_IN });
      } else {
        cap(wall, oSeg, e);
      }
    }
    // lift pins: stout lugs under the forward flaps; underside exactly at PIN_Y, |z| 4.3 (hull) .. 5.8
    for (const sgn of [1, -1]) {
      const L = (z, hw, y1) => [[-hw, PIN_Y, sgn * z], [hw, PIN_Y, sgn * z], [hw, y1, sgn * z], [-hw, y1, sgn * z]];
      loft(b, [L(4.2, 0.4, PIN_Y + 0.6), L(5.66, 0.4, PIN_Y + 0.6), L(5.8, 0.33, PIN_Y + 0.52)], P_DARK);
      if (full) {
        const G = (x) => [[x, PIN_Y + 0.6, sgn * 4.15], [x, PIN_Y + 0.6, sgn * 5.3], [x, PIN_Y + 1.4, sgn * 4.12]];
        loft(b, [G(-0.13), G(0.13)], P_DARK);      // gusset
      }
    }
    // slim hinge fairings along the four flap roots: tiled on the windward half, steel on the leeward half
    const nSt = full ? 14 : 6, hSeg = full ? 10 : 4;
    const fairing = (sgn, y0, y1, zFn, rMax) => {
      const path = [], rad = [];
      for (let k = 0; k < nSt; k++) {
        const t = k / (nSt - 1), y = y0 + (y1 - y0) * t;
        path.push([y, sgn * zFn(y)]);
        rad.push(rMax * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.55));
      }
      sweep(b, path, rad, hSeg, -Math.PI / 2, Math.PI / 2, P_TILE);
      sweep(b, path, rad, hSeg, Math.PI / 2, Math.PI * 1.5, P_STEEL2);
    };
    for (const sgn of [1, -1]) {
      fairing(sgn, -24.9 + TY, -10.7 + TY, () => R, 0.42);
      fairing(sgn, 12.0 + NY, 22.5 + NY, (y) => noseR(y) - 0.04, 0.38);
    }
    if (full) {
      // raceway (cable cover) along the leeward meridian, y -22 .. +6, ramped ends
      const xb = -(R - 0.06), xt = -(R + 0.17);
      const RL = (y, top) => [[xb, y, -0.30], [xb, y, 0.30], [top, y, 0.20], [top, y, -0.20]];
      loft(b, [RL(-22.0 + TY, xb - 0.02), RL(-21.5 + TY, xt), RL(5.5 + NY, xt), RL(6.0 + NY, xb - 0.02)], P_STEEL2);
      // five barely-proud ring stiffeners on the steel side, each sitting on a weld ring
      for (const y of [2, 6, 11, 15, WELD_N].map((k) => -HALF + WELD0 + k * WELD_DS)) {
        revolve(b, {
          prof: withNormals([[R - 0.012, y - 0.11], [R + 0.035, y - 0.07], [R + 0.035, y + 0.07], [R - 0.012, y + 0.11]]),
          segs: segSteel, phi0: PHI_T1, phi1: PHI_T0 + TAU, pal: P_STEEL2,
        });
      }
    }
    return toGeo(b);
  };
  // inner liner of a centre bell (throat disc + inner wall); uv.y runs 0 at the throat to 1 at the lip
  const buildGlowGeo = () => {
    const b = newB(), rows = 10, yTop = ENGINE_Y + C_LEN;
    const wall = bellWall(NOZZLE_R, C_LEN, ENGINE_Y, 0, rows, true);
    const prof = [[0, yTop, 0, -1], [bellRin(NOZZLE_R, 0), yTop, 0, -1]], uvs = [[0.5, 0.0], [0.5, 0.12]];
    for (let k = 0; k <= rows; k++) { prof.push(wall[k]); uvs.push([0.5, 0.12 + 0.88 * k / rows]); }
    revolve(b, { prof, uv: uvs, segs: 24 });
    return toGeo(b);
  };

  // ── procedural textures and the three shared materials ─────────────────────
  // Hull textures are unique (non-repeating): u = fraction around the sector, v = arc length / S_TOTAL.
  const buildMaterials = () => {
    const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const caps = ctx.renderer && ctx.renderer.capabilities;
    const aniso = Math.max(1, caps && caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 1);
    const byte = (x) => (x < 0 ? 0 : x > 255 ? 255 : Math.round(x));
    const enc = (x) => byte(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));   // linear -> sRGB byte
    const A = (v) => v.toFixed(3);
    const dataTex = (arr, w, h, mips, srgb) => {
      const t = new THREE.DataTexture(arr, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.magFilter = THREE.LinearFilter;
      t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      t.generateMipmaps = !!mips;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      if (mips) t.anisotropy = aniso;
      t.needsUpdate = true;
      return t;
    };
    const canvasTex = (cv, srgb) => {
      const t = new THREE.CanvasTexture(cv);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = aniso;
      return t;
    };
    // soft low-frequency mottling multiplied over a whole canvas
    const mottle = (g, W, H, nw, nh, fx, fy, lo, hi, alpha, seed) => {
      const c = mkCanvas(nw, nh), x = c.getContext('2d'), im = x.createImageData(nw, nh), d = im.data;
      for (let j = 0; j < nh; j++) for (let i = 0; i < nw; i++) {
        const v = lo + (hi - lo) * fbm(i * fx + seed, j * fy + 3.3, 3), o = (j * nw + i) * 4;
        d[o] = v; d[o + 1] = v; d[o + 2] = v; d[o + 3] = 255;
      }
      x.putImageData(im, 0, 0);
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'multiply';
      g.globalAlpha = alpha;
      g.imageSmoothingEnabled = true;
      g.drawImage(c, 0, 0, W, H);
      g.restore();
    };

    // ---- stainless steel ----------------------------------------------------
    // roughness / metalness (G / B) and a gentle normal map: weld-ring creases, sheet buckling, blotches
    const DW = lowTier ? 128 : 256, DH = lowTier ? 512 : 1024;
    const NORMAL_GAIN = 8;                          // slopes are stored x8 (8-bit precision); normalScale undoes it
    const ventS0 = arcOfY(14.2 + NY), ventS1 = arcOfY(15.6 + NY), ventHalfU = 0.044;
    const sData = new Uint8Array(DW * DH * 4), sNorm = new Uint8Array(DW * DH * 4), hgt = new Float32Array(DW * DH);
    for (let j = 0; j < DH; j++) {
      const s = (j + 0.5) / DH * S_TOTAL;
      const m = (((s - WELD0) % WELD_DS) + WELD_DS) % WELD_DS, dW = Math.min(m, WELD_DS - m);
      const ringTone = (hash2(Math.floor((s - WELD0) / WELD_DS), 77) - 0.5) * 0.07;
      const soot = Math.max(0, 1 - s / 3.2), soot2 = soot * soot;
      for (let i = 0; i < DW; i++) {
        const u = (i + 0.5) / DW, x = u * LU_STEEL, o = (j * DW + i) * 4;
        const blot = fbm(x / 2.3 + 11.0, s / 1.5 + 5.0, 3) - 0.5;
        const streak = vnoise(x * 2.6 + 3.0, s / 7.0) - 0.5;
        let rough = Math.max(0.2, 0.32 + blot * 0.22 + ringTone + streak * 0.05 + 0.13 * Math.exp(-dW / 0.045) + soot2 * 0.22);
        let metal = 1 - soot2 * 0.25;
        if (Math.abs(u - 0.5) < ventHalfU && s > ventS0 && s < ventS1) { rough = 0.62; metal = 0.3; }
        // height (m): buckling between frames, a shallow crease at every weld ring, slight barrelling
        hgt[j * DW + i] = 0.026 * (fbm(x / 1.9 + 3.1, s / 1.25 + 7.7, 3) - 0.5) - 0.0046 * Math.exp(-dW / 0.09)
          + 0.0016 * Math.cos(TAU * m / WELD_DS) + 0.0010 * streak;
        sData[o] = 255; sData[o + 1] = byte(rough / STEEL_ROUGH * 255); sData[o + 2] = byte(metal * 255); sData[o + 3] = 255;
      }
    }
    // three.js builds the tangent frame from uv derivatives and scales T and B by the longer of the two,
    // so on this anisotropic unwrap (u spans LU_STEEL metres, v spans S_TOTAL) slopes are pre-divided here.
    const dxm = LU_STEEL / DW, dym = S_TOTAL / DH, lmax = Math.max(LU_STEEL, S_TOTAL);
    const kT = NORMAL_GAIN * lmax / S_TOTAL, kB = NORMAL_GAIN * lmax / LU_STEEL;
    for (let j = 0; j < DH; j++) {
      const j0 = Math.max(0, j - 1), j1 = Math.min(DH - 1, j + 1);
      for (let i = 0; i < DW; i++) {
        const i0 = Math.max(0, i - 1), i1 = Math.min(DW - 1, i + 1), o = (j * DW + i) * 4;
        const nx = -(hgt[j * DW + i1] - hgt[j * DW + i0]) / ((i1 - i0) * dxm) * kT;
        const ny = -(hgt[j1 * DW + i] - hgt[j0 * DW + i]) / ((j1 - j0) * dym) * kB;
        const il = 1 / Math.hypot(nx, ny, 1);
        sNorm[o] = byte((nx * il * 0.5 + 0.5) * 255); sNorm[o + 1] = byte((ny * il * 0.5 + 0.5) * 255);
        sNorm[o + 2] = byte((il * 0.5 + 0.5) * 255); sNorm[o + 3] = 255;
      }
    }
    // subtle colour map (multiplies the steel colour): ring-to-ring tone steps, streaks, weld heat tint
    const paintSteel = () => {
      const SW = lowTier ? 256 : 1024, SH = lowTier ? 1024 : 2048;
      const cs = mkCanvas(SW, SH), g = cs.getContext('2d');
      g.fillStyle = 'rgb(252,252,253)'; g.fillRect(0, 0, SW, SH);
      mottle(g, SW, SH, 48, 192, 0.11, 0.075, 230, 255, 0.6, 21.7);
      g.setTransform(SW / LU_STEEL, 0, 0, -SH / S_TOTAL, 0, SH);      // metric canvas: x = metres around, y = arc length
      const rnd = ctx.rng(40170);
      for (let k = -1; WELD0 + k * WELD_DS < S_TOTAL; k++) {
        const s0 = WELD0 + k * WELD_DS;
        g.fillStyle = rnd() < 0.5 ? 'rgba(58,62,70,' + A(0.02 + 0.07 * rnd()) + ')' : 'rgba(255,255,255,' + A(0.05 + 0.12 * rnd()) + ')';
        g.fillRect(0, s0, LU_STEEL, WELD_DS);
        g.fillStyle = 'rgba(60,62,68,0.36)';
        g.fillRect(rnd() * LU_STEEL, s0, 0.03, WELD_DS);              // one vertical seam per ring
      }
      const nStreak = lowTier ? 170 : 340;
      for (let k = 0; k < nStreak; k++) {
        const x = rnd() * LU_STEEL, s0 = rnd() * S_TOTAL, len = 0.8 + rnd() * rnd() * 14, wd = 0.025 + rnd() * 0.07, a = 0.02 + 0.05 * rnd();
        g.fillStyle = rnd() < 0.62 ? 'rgba(50,54,62,' + A(a) + ')' : 'rgba(255,255,255,' + A(a * 1.3) + ')';
        g.fillRect(x, s0, wd, len);
        g.fillRect(x - wd * 0.5, s0 + len * 0.15, wd * 2, len * 0.7);
      }
      for (let k = 0; WELD0 + k * WELD_DS < S_TOTAL; k++) {
        const s0 = WELD0 + k * WELD_DS;
        g.fillStyle = 'rgba(120,104,84,0.10)'; g.fillRect(0, s0 - 0.11, LU_STEEL, 0.22);      // straw heat tint
        g.fillStyle = 'rgba(74,88,110,0.10)'; g.fillRect(0, s0 - 0.055, LU_STEEL, 0.11);       // bluish band
        g.fillStyle = 'rgba(58,60,66,0.5)'; g.fillRect(0, s0 - 0.014, LU_STEEL, 0.028);        // the bead
      }
      const xMid = LU_STEEL * 0.5;                                    // leeward meridian (u = 0.5)
      g.fillStyle = 'rgba(70,74,80,0.30)'; g.fillRect(xMid - 0.32, 3.0, 0.64, 28.0);          // raceway footprint
      g.fillStyle = 'rgba(240,241,243,0.55)'; g.fillRect(xMid - 0.2, 3.0, 0.4, 28.0);
      const sootGrad = g.createLinearGradient(0, 0, 0, 3.4);          // heat staining above the engine bay
      sootGrad.addColorStop(0, 'rgba(44,38,34,0.42)'); sootGrad.addColorStop(1, 'rgba(44,38,34,0)');
      g.fillStyle = sootGrad; g.fillRect(0, 0, LU_STEEL, 3.4);
      const vw = LU_STEEL * ventHalfU * 2;                            // small dark vent patch near the nose
      g.fillStyle = 'rgba(30,31,34,0.94)'; g.fillRect(xMid - vw / 2, ventS0, vw, ventS1 - ventS0);
      g.fillStyle = 'rgba(110,114,120,0.5)';
      for (let k = 1; k < 5; k++) g.fillRect(xMid - vw * 0.4, ventS0 + (ventS1 - ventS0) * k / 5, vw * 0.8, 0.03);
      return canvasTex(cs, true);
    };

    // ---- heat-shield tiles: unique albedo + roughness canvases, hexagons about 0.3 m across ----
    const paintTiles = () => {
      const tW = lowTier ? 512 : 1024, tH = lowTier ? 1024 : 2048;
      const ca = mkCanvas(tW, tH), ga = ca.getContext('2d'), cr = mkCanvas(tW / 2, tH / 2), gr = cr.getContext('2d');
      const grey = (v) => { const q = byte(v * 255); return 'rgb(' + q + ',' + q + ',' + q + ')'; };
      ga.fillStyle = 'rgb(74,74,76)'; ga.fillRect(0, 0, tW, tH);                 // joints: slightly lighter, rougher
      gr.fillStyle = grey(0.85 / TILE_ROUGH); gr.fillRect(0, 0, tW / 2, tH / 2);
      ga.setTransform(tW / LU_TILE, 0, 0, -tH / S_TOTAL, 0, tH);
      gr.setTransform(tW / 2 / LU_TILE, 0, 0, -tH / 2 / S_TOTAL, 0, tH / 2);
      const hw = 0.30, rowH = hw * Math.sqrt(3) / 2, inset = 0.945, hr = hw / Math.sqrt(3) * inset, hx2 = hw * 0.5 * inset;
      const sCap = S_TOTAL - 1.25;                                               // no joints on the very tip
      for (let row = -1; row * rowH < sCap; row++) {
        const cy = row * rowH, off = (row & 1) ? hw * 0.5 : 0;
        for (let col = -1; col * hw < LU_TILE + hw; col++) {
          const cx = col * hw + off, h1 = hash2(col, row), h2 = hash2(col + 911, row - 377), h3 = hash2(col - 131, row + 613);
          let lvl = 43 + 7 * h1, rough = 0.60 + (h3 - 0.5) * 0.14;
          if (vnoise(col / 6 + 4.2, row / 9 + 1.7) > 0.72) lvl += 5;             // patches of slightly newer tiles
          if (h2 < 0.035) { lvl = 60 + 22 * h3; rough = 0.72; }                  // a handful of greyer tiles
          else if (h2 > 0.975) { lvl = 37; rough = 0.45; }                       // a few darker, glossier ones
          const q = Math.round(lvl);
          ga.fillStyle = 'rgb(' + q + ',' + q + ',' + (q + 1) + ')';
          gr.fillStyle = grey(rough / TILE_ROUGH);
          for (const gx of [ga, gr]) {
            gx.beginPath();
            gx.moveTo(cx, cy + hr); gx.lineTo(cx - hx2, cy + hr * 0.5); gx.lineTo(cx - hx2, cy - hr * 0.5);
            gx.lineTo(cx, cy - hr); gx.lineTo(cx + hx2, cy - hr * 0.5); gx.lineTo(cx + hx2, cy + hr * 0.5);
            gx.closePath();
            gx.fill();
          }
        }
      }
      ga.fillStyle = 'rgb(46,46,47)'; ga.fillRect(0, sCap, LU_TILE, S_TOTAL - sCap + 0.1);
      gr.fillStyle = grey(0.6 / TILE_ROUGH); gr.fillRect(0, sCap, LU_TILE, S_TOTAL - sCap + 0.1);
      mottle(ga, tW, tH, 64, 192, 0.09, 0.07, 208, 255, 0.5, 5.1);
      return [canvasTex(ca, true), canvasTex(cr, false)];
    };
    // 2D canvas is the only non-WebGL dependency here: if it is ever unavailable, fall back to flat colours
    let steelMap = null, tileMaps = null;
    try { steelMap = paintSteel(); } catch (err) { steelMap = null; console.warn('[ship] steel colour map skipped:', err); }
    try { tileMaps = paintTiles(); } catch (err) { tileMaps = null; console.warn('[ship] tile maps skipped:', err); }

    // ---- palette for the small parts (8 slots x 4 gradient rows) and the nozzle glow ramp ----
    const palC = new Uint8Array(8 * 4 * 4), palD = new Uint8Array(8 * 4 * 4);
    const setPal = (idx, rows, rough, metal) => {
      for (let r = 0; r < 4; r++) {
        const c = rows[Math.min(r, rows.length - 1)], o = (r * 8 + idx) * 4;
        palC[o] = c[0]; palC[o + 1] = c[1]; palC[o + 2] = c[2]; palC[o + 3] = 255;
        palD[o] = 255; palD[o + 1] = byte(rough * 255); palD[o + 2] = byte(metal * 255); palD[o + 3] = 255;
      }
    };
    setPal(P_STEEL, [[189, 192, 195]], 0.34, 1.0);                             // flat stand-in for the textured steel (lite flaps)
    setPal(P_TILE, [[49, 49, 50]], 0.62, 0.0);
    setPal(P_DARK, [[74, 76, 80]], 0.5, 0.9);                                  // dark steel: lift pins, skirt rim
    setPal(P_BELL, [[58, 52, 48], [64, 58, 55], [76, 72, 70], [92, 90, 90]], 0.5, 0.8);   // heat-stained bells
    setPal(P_BAY, [[15, 15, 16]], 0.85, 0.1);
    setPal(P_BELL_IN, [[30, 27, 25]], 0.55, 0.8);
    setPal(P_STEEL2, [[185, 188, 192]], 0.4, 1.0);                             // raceway, stiffeners, fairings
    setPal(P_SKIRT, [[117, 117, 118]], 0.53, 0.75);                            // skirt lip, steel side: what the hull's steel maps reach at their lower edge
    const GN = 32, glow = new Uint8Array(GN * 4);                              // v = 0 throat (white-hot) .. 1 lip (orange)
    for (let j = 0; j < GN; j++) {
      const v = j / (GN - 1), w = 0.2 + 0.8 * Math.pow(1 - v, 1.6), k = Math.pow(v, 0.8);
      glow[j * 4] = enc(w); glow[j * 4 + 1] = enc(w * (0.86 - 0.40 * k)); glow[j * 4 + 2] = enc(w * (0.66 - 0.50 * k)); glow[j * 4 + 3] = 255;
    }

    // effective steel roughness = STEEL_ROUGH * map (mean about 0.32); effective tile roughness about 0.6
    const steel = new THREE.MeshStandardMaterial({
      color: 0xc9ccd0, metalness: 1.0, roughness: STEEL_ROUGH,
      map: steelMap, roughnessMap: dataTex(sData, DW, DH, true, false), normalMap: dataTex(sNorm, DW, DH, true, false),
    });
    steel.metalnessMap = steel.roughnessMap;
    steel.normalScale.set(1 / NORMAL_GAIN, 1 / NORMAL_GAIN);
    steel.name = 'shipSteel';
    const tile = new THREE.MeshStandardMaterial(tileMaps
      ? { color: 0xffffff, metalness: 0.0, roughness: TILE_ROUGH, map: tileMaps[0], roughnessMap: tileMaps[1] }
      : { color: 0x313132, metalness: 0.0, roughness: 0.6 });
    tile.name = 'shipTiles';
    const pal = new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 1.0, roughness: 1.0, map: dataTex(palC, 8, 4, false, true), roughnessMap: dataTex(palD, 8, 4, false, false),
    });
    pal.metalnessMap = pal.roughnessMap;
    pal.name = 'shipParts';
    return { steel, tile, pal, glowTex: dataTex(glow, 1, GN, false, true) };
  };

  // ── assemble ───────────────────────────────────────────────────────────────
  if (!K.mats) K.mats = buildMaterials();
  const M = K.mats;
  const group = new THREE.Group();
  group.name = lite ? 'shipLite' : 'ship';
  const engineAnchors = ENG_C.map((e) => new THREE.Vector3(e[0], ENGINE_Y, e[1]));
  const add = (geo, mat, name) => { const m = new THREE.Mesh(geo, mat); m.name = name; group.add(m); return m; };
  let setFlaps, setGlow;

  if (lite) {
    // 4 draw calls: hull steel, hull tiles, engines/pins/fairings, posed flaps
    if (!K.lite) {
      const h = buildHull(28, 24, 1, 12, 3);
      K.lite = { steel: h.steel, tile: h.tile, parts: buildStatic(false, 28, 24), flaps: buildLiteFlaps() };
    }
    const L = K.lite, F = L.flaps;
    add(L.steel, M.steel, 'hullSteel');
    add(L.tile, M.tile, 'hullTiles');
    add(L.parts, M.pal, 'engines');
    const fg = new THREE.BufferGeometry();
    const pa = new THREE.BufferAttribute(new Float32Array(F.p.length), 3);
    const na = new THREE.BufferAttribute(new Float32Array(F.n.length), 3);
    fg.setAttribute('position', pa);
    fg.setAttribute('normal', na);
    fg.setAttribute('uv', F.uv);
    fg.setIndex(F.index);
    fg.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 28);     // covers every fold angle
    add(fg, M.pal, 'flaps');
    let lastF = NaN, lastA = NaN;
    setFlaps = (fwd, aft) => {
      fwd = +fwd || 0; aft = +aft || 0;
      if (fwd === lastF && aft === lastA) return;
      lastF = fwd; lastA = aft;
      const P = pa.array, Nn = na.array, bp = F.p, bn = F.n;
      for (const part of F.parts) {
        const d = part.def, a = d.fwd ? fwd : aft, mz = part.mz;
        const ca = Math.cos(a), sa = Math.sin(a), cc = Math.cos(d.cant), sc = Math.sin(d.cant);
        for (let k = part.start, e = part.start + part.count; k < e; k++) {
          const o = k * 3;
          let x = bp[o], y = bp[o + 1], z = bp[o + 2];
          let x1 = x * ca - z * sa, z1 = x * sa + z * ca;                     // fold about the hinge line, toward -X
          P[o] = x1; P[o + 1] = d.hinge[0] + y * cc + z1 * sc; P[o + 2] = mz * (d.hinge[1] - y * sc + z1 * cc);
          x = bn[o]; y = bn[o + 1]; z = bn[o + 2];
          x1 = x * ca - z * sa; z1 = x * sa + z * ca;
          Nn[o] = x1; Nn[o + 1] = y * cc + z1 * sc; Nn[o + 2] = mz * (-y * sc + z1 * cc);
        }
      }
      pa.needsUpdate = true;
      na.needsUpdate = true;
    };
    setGlow = () => {};
    setFlaps(0, 0);
  } else {
    if (!K.full) {
      const sT = lowTier ? 36 : 52, sS = lowTier ? 32 : 46, arc = lowTier ? 5 : 8;
      const h = buildHull(sT, sS, 2, lowTier ? 14 : 24, lowTier ? 4 : 6);
      K.full = {
        steel: h.steel, tile: h.tile, parts: buildStatic(true, sT, sS),
        flapF: flapGeometry(FWD, arc), flapA: flapGeometry(AFT, arc), glow: buildGlowGeo(),
      };
    }
    const G = K.full;
    add(G.steel, M.steel, 'hullSteel');
    add(G.tile, M.tile, 'hullTiles');
    add(G.parts, M.pal, 'parts');
    // flaps: side (mirror z for the -Z pair) > hinge frame > fold node > plate
    const folds = [];
    for (const spec of [[FWD, 1, G.flapF], [FWD, -1, G.flapF], [AFT, 1, G.flapA], [AFT, -1, G.flapA]]) {
      const def = spec[0];
      const side = new THREE.Group();
      side.scale.z = spec[1];
      const hinge = new THREE.Group();
      hinge.position.set(0, def.hinge[0], def.hinge[1]);
      hinge.rotation.x = -def.cant;
      const fold = new THREE.Group();
      fold.name = (def.fwd ? 'flapFwd' : 'flapAft') + (spec[1] > 0 ? 'PosZ' : 'NegZ');
      fold.add(new THREE.Mesh(spec[2].tile, M.tile));
      fold.add(new THREE.Mesh(spec[2].steel, M.steel));
      hinge.add(fold);
      side.add(hinge);
      group.add(side);
      folds.push(fold);
    }
    setFlaps = (fwd, aft) => {
      fwd = +fwd || 0; aft = +aft || 0;
      folds[0].rotation.y = -fwd;
      folds[1].rotation.y = -fwd;
      folds[2].rotation.y = -aft;
      folds[3].rotation.y = -aft;
    };
    // glowing inner liners of the three centre bells (per-instance materials)
    const glowMats = ENG_C.map((e, k) => {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x15120f, metalness: 0.8, roughness: 0.55, emissive: 0xffffff, emissiveMap: M.glowTex, emissiveIntensity: 0,
      });
      const m = add(G.glow, mat, 'nozzleGlow' + k);
      m.position.set(e[0], 0, e[1]);
      return mat;
    });
    setGlow = (t3) => {
      for (let k = 0; k < 3; k++) glowMats[k].emissiveIntensity = GLOW_MAX * cl01(t3 ? +t3[k] : 0);
    };
  }

  return { group, setFlaps, setGlow, engineAnchors, nozzleRadius: NOZZLE_R };
}
