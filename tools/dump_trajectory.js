// Samples the cinematic's keyframe choreography (src/05_choreo.js) outside the browser and writes, for every 1/30 s,
// the pose and the relative wind the vehicle would see at that pose and pace, expressed in the CAD model's axes
// (+X belly, +Z nose). These are animation values, not a computed flight path.
//   node tools/dump_trajectory.js cad/out/trajectory.json                       the ship's catch (chapter 5)
//   node tools/dump_trajectory.js cad/out/trajectory_booster.json booster       the booster's catch (chapter 3): +X away
//                                                                               from the tower, 3 centre + 10 middle engines
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
}
class Quaternion {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  setFromAxisAngle(a, ang) { const s = Math.sin(ang / 2); this.x = a.x * s; this.y = a.y * s; this.z = a.z * s; this.w = Math.cos(ang / 2); return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  multiply(q) {
    const ax = this.x, ay = this.y, az = this.z, aw = this.w, bx = q.x, by = q.y, bz = q.z, bw = q.w;
    this.x = ax * bw + aw * bx + ay * bz - az * by; this.y = ay * bw + aw * by + az * bx - ax * bz;
    this.z = az * bw + aw * bz + ax * by - ay * bx; this.w = aw * bw - ax * bx - ay * by - az * bz; return this;
  }
}
const BOOSTER = process.argv[3] === 'booster';
const src = ['00_core.js', '05_choreo.js', '06_booster_choreo.js'].map((f) => fs.readFileSync(path.join(root, 'src', f), 'utf8')).join('\n');
const { choreo, C } = new Function('THREE', src + `\nreturn { choreo: ${BOOSTER ? 'createBoosterChoreo' : 'createChoreo'}({}), C };`)({ Vector3, Quaternion });
const T = BOOSTER ? C.BOOSTER.T : C.T;

const FPS = 30, END = T.END, DEG = 180 / Math.PI, r3 = (v) => Math.round(v * 1000) / 1000;
const rows = [];
for (let i = 0; i <= Math.round(END * FPS); i++) {
  const t = i / FPS, p = choreo.sample(t);
  const ca = Math.cos(p.angle), sa = Math.sin(p.angle);
  const wx = -p.vel.x, wy = -p.vel.y;                       // air relative to the vehicle, in the scene's plane
  const uBelly = wx * sa - wy * ca, uNose = wx * ca + wy * sa;
  // angle between the nose and the direction the vehicle moves through the air: 90 = belly first, 180 = tail first
  const aoa = p.speed > 0.05 ? Math.acos(Math.max(-1, Math.min(1, -uNose / p.speed))) * DEG : null;
  rows.push({
    t: r3(t), x: r3(p.pos.x), y: r3(p.pos.y), alt: r3(p.altitude), noseDeg: r3(p.angle * DEG), rateDegS: r3(p.angRate * DEG),
    vx: r3(p.vel.x), vy: r3(p.vel.y), speed: r3(p.speed), windBody: [r3(uBelly), 0, r3(uNose)], aoaDeg: aoa === null ? null : r3(aoa),
    ...(BOOSTER ? { throttle: [...p.throttle, ...p.mid].map(r3), phase: p.phase }
      : { throttle: p.throttle.map(r3), flapFwd: r3(p.flaps.fwd), flapAft: r3(p.flaps.aft), phase: p.phase }),
  });
}
const out = path.resolve(process.argv[2] || path.join(root, 'cad/out/trajectory.json'));
fs.writeFileSync(out, JSON.stringify({ fps: FPS, end: END, T, note: 'keyframe animation values; windBody is in CAD axes (+X belly, +Z nose), m/s', rows }));
for (const t of [0, 3, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24, 26, 27, 27.25, 28, 34, 40]) {
  const r = rows[Math.round(t * FPS)];
  if (!r) continue;
  console.log(String(t).padStart(5), 'alt', String(r.alt).padStart(8), 'nose', String(r.noseDeg).padStart(8), 'rate', String(r.rateDegS).padStart(7),
    'speed', String(r.speed).padStart(7), 'aoa', String(r.aoaDeg).padStart(8), 'wind', JSON.stringify(r.windBody), 'thr', r.throttle.join('/'), 'flap', r.flapFwd, r.flapAft, r.phase);
}
console.log('wrote', out, rows.length, 'rows');
