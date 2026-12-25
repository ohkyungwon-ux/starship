// Runs every chapter of the simulator outside the browser and writes all of its numbers.
//
//   node tools/simulate.js                 into data/, 30 rows a second
//   node tools/simulate.js <folder> <fps>
//
// <chapter>.csv   the time history of one chapter
// columns.csv     what each column means, its unit, and whether it is the animation's own value (scene), worked out from it
//                 (derived), resting on an assumed mass (estimate), or interpolated between solved flow states (cfd)
// summary.json    event times, peaks and assumptions
// all.json        everything above in one file
const fs = require('fs');
const path = require('path');
const load = require('../tests/load.js');

const out = path.resolve(process.argv[2] || path.join(load.root, 'data')), fps = Number(process.argv[3]) || 30;
if (!(fps >= 1 && fps <= 240)) { console.error('fps must be between 1 and 240'); process.exit(1); }
const { telemetry, C, MASS, missionClock, launch, CFD_FILM } = load();
fs.mkdirSync(out, { recursive: true });

const meta = new Map(), summary = {
  note: '연출 시뮬레이터의 값이며 실제 비행 기록이 아닙니다.', fps,
  assumptions: { launchDryKg: launch.assumed.dry, launchIspS: launch.assumed.isp, launchCd: launch.assumed.cd, boosterCatchKg: MASS.booster, shipCatchKg: MASS.ship, air: 'International Standard Atmosphere, no wind' },
  published: { launchThrustN: launch.published.thrust, launchPropellantKg: launch.published.propellant }, chapters: {},
};
const all = { ...summary, columns: {}, rows: {} };
const r4 = (v) => (typeof v === 'number' ? Number(v.toPrecision(7)) : v);
for (const [id, tel] of Object.entries(telemetry)) {
  fs.writeFileSync(path.join(out, id + '.csv'), tel.csv(fps));
  const rows = tel.rows(fps), peak = (k) => { let b = null; for (const r of rows) if (r[k] !== null && r[k] !== undefined && (!b || r[k] > b.value)) b = { value: r4(r[k]), t: r4(r.t) }; return b; };
  for (const c of tel.columns) meta.set(c.key, { ...c, chapters: [...(meta.get(c.key) || { chapters: [] }).chapters, id] });
  const engines = []; let lit = -1;
  for (const r of rows) if (r.lit !== lit) { lit = r.lit; engines.push({ t: r4(r.t), mission: missionClock(r.mission), lit }); }
  const phases = []; let ph = null;
  for (const r of rows) if (r.phase !== ph) { ph = r.phase; phases.push({ t: r4(r.t), mission: missionClock(r.mission), phase: ph }); }
  summary.chapters[id] = {
    seconds: rows[rows.length - 1].t, rows: rows.length, from: missionClock(rows[0].mission), to: missionClock(rows[rows.length - 1].mission), phases, engines,
    max: { speed: peak('speed'), altitude: peak('altitude'), mach: peak('mach'), q: peak('q'), felt: peak('felt') },
  };
  all.columns[id] = tel.columns.map((c) => c.key);
  all.rows[id] = rows.map((r) => tel.columns.map((c) => r4(r[c.key])));
  console.log(id.padEnd(8), String(rows.length).padStart(5), 'rows', String(tel.columns.length).padStart(3), 'columns');
}
const q = (s) => (/[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
fs.writeFileSync(path.join(out, 'columns.csv'), 'key,unit,kind,label,chapters\n' + [...meta.values()].map((c) => [c.key, c.unit, c.kind, q(c.label), c.chapters.join(' ')].join(',')).join('\n') + '\n');
if (CFD_FILM) summary.cfd = Object.fromEntries(Object.entries(CFD_FILM).map(([k, v]) => [k, v.states]));
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');
fs.writeFileSync(path.join(out, 'all.json'), JSON.stringify({ ...all, chapters: summary.chapters, cfd: summary.cfd }) + '\n');
console.log('wrote', out);
