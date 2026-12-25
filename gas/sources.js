// The engines as sources for the gas solvers: where the exhaust leaves the vehicle, which way, and how hard it pushes, 30 times a second.
//   node gas/sources.js > sources.json
const load = require('../tests/load.js');
const { C, launch, booster, ship } = load();
const sum = (l) => l.reduce((a, b) => a + b, 0), out = {}, v3 = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }, copy(o) { return this.set(o.x, o.y, o.z); } });
const THRUST = 8240e3 * 9.81 / 33;                                                 // N of one engine, from the published total
for (const [id, ch] of [['launch', launch], ['booster', booster], ['ship', ship]]) {
  const T = id === 'launch' ? C.FLIGHT.LAUNCH : id === 'booster' ? C.BOOSTER.T : C.T, y = id === 'ship' ? C.SHIP.engineY : C.BOOSTER.engineY, end = ch.end || T.END;
  const pose = ch.newPose(), rows = [];
  for (let i = 0; i <= Math.round(end * 30); i++) {
    const t = i / 30, p = ch.sample(t, pose), c = Math.cos(p.angle), s = Math.sin(p.angle);
    const all = [...p.throttle, ...(p.mid || []), ...(p.outer ? new Array(20).fill(p.outer) : [])], lit = all.filter((x) => x > 0.02);
    const start = Math.max(0, ...(p.startup || []).filter((x) => x < 0.999));
    rows.push([t, p.pos.x + c * y, p.pos.y + s * y, p.pos.z, -c, -s, 0, sum(all) * THRUST, lit.length, lit.length ? sum(lit) / lit.length : 0, start]);
  }
  out[id] = { end, rows };
}
out.wind = C.WIND; out.mount = C.MOUNT; out.towerB = C.TOWER_B;
process.stdout.write(JSON.stringify(out));
