// Reads the Gmsh mesh of the air box (format 2.2, metres) and writes what the process video draws:
//   the cross-section of the tetrahedra with the plane y = 0, as line segments in (x, z), and the ship's surface triangles.
// Usage: node tools/mesh_preview.js cad/out/fluid_bellyflop.msh video/assets/mesh_preview.json
const fs = require('fs');
const [src, dst] = process.argv.slice(2);
const lines = fs.readFileSync(src, 'latin1').split('\n').map((l) => (l.charCodeAt(l.length - 1) === 13 ? l.slice(0, -1) : l));
let i = lines.indexOf('$PhysicalNames');
const names = {};
for (let k = 0, n = +lines[i + 1]; k < n; k++) { const p = lines[i + 2 + k].split(' '); names[p[1]] = p[2].replace(/"/g, ''); }
i = lines.indexOf('$Nodes');
const nn = +lines[i + 1];
const X = new Float64Array(nn + 1), Y = new Float64Array(nn + 1), Z = new Float64Array(nn + 1);
for (let k = 0; k < nn; k++) { const p = lines[i + 2 + k].split(' '); const id = +p[0]; X[id] = +p[1]; Y[id] = +p[2]; Z[id] = +p[3]; }
i = lines.indexOf('$Elements');
const ne = +lines[i + 1];
const r2 = (v) => Math.round(v * 100) / 100;
const seg = [], ship = [];
let tets = 0, cut = 0;
const EDGES = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
for (let k = 0; k < ne; k++) {
  const p = lines[i + 2 + k].split(' ');
  const type = +p[1], ntag = +p[2], phys = names[p[3]], n = p.slice(3 + ntag).map(Number);
  if (type === 2 && phys === 'ship') { for (const id of n) ship.push(r2(X[id]), r2(Y[id]), r2(Z[id])); continue; }
  if (type !== 4) continue;
  tets++;
  const ys = n.map((id) => Y[id]);
  if (Math.min(...ys) >= 0 || Math.max(...ys) <= 0) continue;
  const pts = [];
  for (const [a, b] of EDGES) {
    const ya = ys[a], yb = ys[b];
    if ((ya < 0) !== (yb < 0)) { const s = ya / (ya - yb); pts.push([X[n[a]] + s * (X[n[b]] - X[n[a]]), Z[n[a]] + s * (Z[n[b]] - Z[n[a]])]); }
  }
  if (pts.length < 3) continue;
  cut++;
  const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length, cz = pts.reduce((s, q) => s + q[1], 0) / pts.length;
  pts.sort((u, v) => Math.atan2(u[1] - cz, u[0] - cx) - Math.atan2(v[1] - cz, v[0] - cx));
  for (let j = 0; j < pts.length; j++) { const u = pts[j], v = pts[(j + 1) % pts.length]; seg.push(r2(u[0]), r2(u[1]), r2(v[0]), r2(v[1])); }
}
fs.writeFileSync(dst, JSON.stringify({ nodes: nn, tets, cut, segments: seg, ship }));
console.log('nodes', nn, 'tets', tets, 'tets cut by y=0', cut, 'segments', seg.length / 4, 'ship triangles', ship.length / 9, 'bytes', fs.statSync(dst).size);
