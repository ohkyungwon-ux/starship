// node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const load = require('./load.js');

const { C, ship, booster, launch, staging, entry, missionClock } = load();
const B = C.BOOSTER, T = B.T, DEG = Math.PI / 180;
const at = (t) => booster.sample(t, booster.newPose());
const every = (dt, fn) => { for (let t = 0; t <= T.END + 1e-9; t += dt) fn(at(t), t); };

test('the ship chapter still produces the trajectory the CFD was run on', () => {
  const out = path.join(os.tmpdir(), 'traj-' + process.pid + '.json');
  execFileSync(process.execPath, [path.join(load.root, 'tools/dump_trajectory.js'), out], { stdio: 'pipe' });
  const same = fs.readFileSync(out, 'utf8') === fs.readFileSync(path.join(load.root, 'cad/out/trajectory.json'), 'utf8');
  fs.unlinkSync(out);
  assert.ok(same);
});

test('booster hangs with its catch points on the rails', () => {
  const p = at(T.CATCH);
  assert.ok(Math.abs(p.pos.y + B.catchPinY - C.TOWER_B.armTopY) < 0.02);
  assert.ok(Math.abs(p.pos.x - C.TOWER_B.x - C.CATCH.x) < 0.05);
  assert.equal(p.pos.z, C.TOWER_B.z);
  assert.equal(p.arms, 1);
});

test('contact is gentle: slow, upright and centred', () => {
  const p = at(T.CATCH - 0.05);
  assert.ok(Math.abs(p.vel.y) <= 1, 'vy ' + p.vel.y);
  assert.ok(Math.abs(p.vel.x) <= 0.5, 'vx ' + p.vel.x);
  assert.ok(Math.abs(p.angle / DEG - 90) <= 1, 'angle ' + p.angle / DEG);
});

test('pose is finite and continuous over the whole chapter', () => {
  let q = null;
  every(1 / 60, (p, t) => {
    for (const v of [p.pos.x, p.pos.y, p.angle, p.speed, p.altitude, p.angRate, p.gimbal, p.arms, p.vent, ...p.throttle, ...p.mid, ...p.fins]) assert.ok(Number.isFinite(v), 't=' + t);
    if (q) {
      assert.ok(Math.hypot(p.pos.x - q.x, p.pos.y - q.y) < 260 / 60, 'jump at ' + t);
      assert.ok(Math.abs(p.angle - q.a) < 0.5 * DEG, 'snap at ' + t);
      assert.ok(p.pos.y <= q.y + 0.05, 'climbs at ' + t);
    }
    q = { x: p.pos.x, y: p.pos.y, a: p.angle };
  });
});

test('engines go 0, 13, 12, 5, 3, 0, as on the broadcast', () => {
  assert.equal(at(T.IGNITE - 0.1).lit, 0);
  assert.equal(at(T.ENGINE_OUT - 0.5).lit, 13);
  assert.equal(at((T.ENGINE_OUT + T.DOWN) / 2).lit, 12);
  const five = at((T.DOWN + T.CATCH) / 2);
  assert.deepEqual([five.lit, five.throttle.filter((v) => v > 0).length, five.mid.filter((v) => v > 0).length], [5, 2, 3]);
  assert.equal(at(T.CATCH).lit, 3);
  assert.equal(at(T.CUTOFF + 0.1).lit, 0);
});

test('hull clears the arms, which are shut under the fins before contact', () => {
  every(1 / 30, (p, t) => {
    const base = p.pos.y - B.length / 2;
    if (base > C.TOWER_B.armTopY || t > T.CATCH) return;                         // tail still above the arms
    const deg = C.ARM.openDeg * (1 - p.arms) * DEG;
    const inner = C.ARM.closedInnerZ + 0.8 + (p.pos.x - C.TOWER_B.x - 7) * Math.tan(deg) - 0.8 / Math.cos(deg);
    assert.ok(inner >= B.radius + 0.4, 'gap ' + inner + ' at ' + t);
  });
  assert.ok(at(T.CATCH - 4).arms === 0 && at(T.CATCH - 0.15).arms === 1);
});

test('times outside the chapter are clamped, and phases are in order', () => {
  assert.deepEqual([at(-5).pos.y, at(99).t], [at(0).pos.y, T.END]);
  const seen = [];
  every(1 / 30, (p) => { if (seen[seen.length - 1] !== p.phase) seen.push(p.phase); });
  assert.deepEqual(seen, booster.phases.map((x) => x.id));
});

// ── the whole flight ──
const run = (ch, dt, fn) => { const p = ch.newPose(); for (let t = 0; t <= ch.duration + 1e-9; t += dt) fn(ch.sample(t, p), t); };

test('events fall on the times SpaceX published', () => {
  const F = C.FLIGHT;
  assert.equal(missionClock(launch.clock(F.LAUNCH.LIFTOFF)), 'T+0:00');
  assert.equal(missionClock(launch.clock(F.LAUNCH.IGNITE)), 'T−0:03');
  assert.equal(missionClock(staging.clock(F.STAGING.MECO)), 'T+2:18');
  assert.equal(missionClock(staging.clock(F.STAGING.IGNITE)), 'T+2:20');
  assert.equal(missionClock(staging.clock(F.STAGING.BOOSTBACK)), 'T+2:25');
  assert.equal(T.CATCH - T.IGNITE, 389 - 364);                              // landing burn 6:04, catch 6:29
  assert.ok(Math.abs(C.T.CATCH - C.T.IGNITE - 18) < 1);                     // ship: 22:31:51 to 22:32:09
  assert.equal(missionClock(entry.clock(F.ENTRY.DEPLOY)), 'T+34:47');
  assert.equal(missionClock(entry.clock(F.ENTRY.DEORBIT - 1e-6)), 'T+1:15:09');
  const lit = [];                                                           // the two burns of one engine
  run(entry, 0.01, (p, t) => { if (!lit.length ? p.lit : (p.lit > 0) !== (lit.length % 2 === 1)) lit.push(entry.clock(t)); });
  const at = (h, m, s) => h * 3600 + m * 60 + s;
  assert.equal(lit.length, 4);
  [at(0, 25, 56), at(0, 26, 16), at(21, 35, 27), at(21, 35, 37)].forEach((v, i) => assert.ok(Math.abs(lit[i] - v) <= 1, 'burn edge ' + i + ': ' + (lit[i] - v)));
  assert.equal(missionClock(entry.clock(F.ENTRY.ENTRY)), 'T+22:10:01');
  assert.equal(missionClock(-3.2), 'T−0:04');
});

test('launch: the stack stands still until liftoff, then climbs clear of the open arms', () => {
  const L = C.FLIGHT.LAUNCH;
  const y0 = launch.sample(0).pos.y;
  assert.equal(launch.sample(L.LIFTOFF).pos.y, y0);
  assert.equal(launch.sample(L.LIFTOFF).lit, 33);
  assert.ok(Math.abs(y0 + B.skirtY - C.MOUNT.topY - 0.55) < 1e-9);
  let y = -1;
  run(launch, 1 / 30, (p, t) => {
    assert.ok(p.pos.y >= y); y = p.pos.y;
    if (p.pos.y - B.length / 2 < C.TOWER_A.height + 10) assert.ok(Math.abs(p.pos.x - C.MOUNT.x) < 3, 'drifts at ' + t);
  });
  const p = launch.sample(L.END);
  assert.ok(p.speed > 150 && p.speed < 320, 'speed ' + p.speed);
});

test('staging: the stages only part, and the booster turns after it is clear', () => {
  const S = C.FLIGHT.STAGING; let gap = 0, a = null;
  run(staging, 1 / 60, (p, t) => {
    const d = Math.hypot(p.ship.pos.x - p.pos.x, p.ship.pos.y - p.pos.y);
    assert.ok(d >= gap - 1e-6, 'closes at ' + t); gap = d;
    if (a !== null && Math.abs(p.angle - a) > 0.02 * DEG) assert.ok(d > C.STACK_Y + 2, 'turns at gap ' + (d - C.STACK_Y));
    a = p.angle;
  });
  assert.equal(staging.sample(0).lit, 33); assert.equal(staging.sample(S.MECO + 1).lit, 3); assert.equal(staging.sample(20).lit, 13);
});

test('flight poses are finite everywhere', () => {
  for (const ch of [launch, staging, entry]) run(ch, 1 / 20, (p, t) => {
    for (const v of [p.pos.x, p.pos.y, p.angle, p.speed, p.altitude, p.ship.pos.x, p.ship.pos.y, p.ship.plasma, p.dip, ch.clock(t)]) assert.ok(Number.isFinite(v));
  });
});

test('ship: three engines, then two, then one before contact', () => {
  const S = C.T, lit = (t) => ship.sample(t, ship.newPose()).throttle.filter((v) => v > 0.005).length;
  assert.deepEqual([S.IGNITE - 0.1, S.IGNITE + 5, S.IGNITE + S.SINGLE_OFF + 1, S.IGNITE + S.PAIR_OFF + 0.5, S.CATCH, S.CUTOFF + 0.1].map(lit), [0, 3, 2, 1, 1, 0]);
});

test('nothing swings after the catches: under 10 cm at the tail', () => {
  for (const [ch, len, t0] of [[ship, 52, C.T.CATCH], [booster, B.length, T.CATCH]]) {
    let a = 0;
    for (let t = t0; t <= ch.duration; t += 1 / 30) a = Math.max(a, Math.abs(ch.sample(t, ch.newPose()).angle - Math.PI / 2));
    assert.ok(a * len < 0.1, 'swing ' + a * len);
  }
});

test('the data tool covers every chapter, and its figures hang together', () => {
  const { telemetry, standardAir } = load();
  assert.deepEqual(Object.keys(telemetry), ['launch', 'staging', 'booster', 'entry', 'ship']);
  for (const [id, tel] of Object.entries(telemetry)) {
    const rows = tel.rows(10);
    for (const r of rows) for (const c of tel.columns) {
      assert.ok(c.key in r, id + '.' + c.key);
      assert.ok(r[c.key] === null || typeof r[c.key] === 'string' || Number.isFinite(r[c.key]), id + '.' + c.key + ' at ' + r.t);
    }
    if (id !== 'staging' && id !== 'entry') for (const r of rows) {
      const n = tel.columns.filter((c) => /^[bs]\d+$/.test(c.key) && r[c.key] > 0.005).length;
      assert.equal(n, r.lit, id + ' engines at ' + r.t);
    }
  }
  assert.ok(Math.abs(standardAir(0).rho - 1.225) < 1e-3 && Math.abs(standardAir(11000).rho - 0.3639) < 2e-3 && standardAir(9e4) === null);
  const hold = telemetry.launch.row(5), up = telemetry.launch.row(7);
  assert.ok(Math.abs(hold.felt - 1) < 1e-6 && up.felt > 1.3 && up.felt < 1.6);
  const speed = telemetry.booster.row(8), dv = (telemetry.booster.row(8.1).vy - telemetry.booster.row(7.9).vy) / 0.2;
  assert.ok(Math.abs(speed.ay - dv) < 0.5);
});

// the Euler and lattice Boltzmann results the film draws
test('gas data: jets and smoke are complete, conserved and in step with the chapters', async () => {
  const zlib = require('zlib'), F = new Function(fs.readFileSync(path.join(load.root, 'src/11_gas_data.js'), 'utf8') + ';return GAS_FILM;')();
  assert.deepEqual(Object.keys(F.jets.fields).sort(), ['all', 'half', 'high', 'low', 'space_one', 'space_three', 'thirteen']);
  const rows = F.csv.jets.trim().split('\n').map((l) => l.split(',')), head = rows.shift(), col = (k) => head.indexOf(k);
  for (const name of ['low', 'half', 'high', 'thirteen', 'all']) {                 // nothing of the thrust is lost on the way down
    const own = rows.filter((r) => r[0] === name).map((r) => +r[col('momentum_N')]), third = own.slice(own.length / 3 | 0, 2 * own.length / 3 | 0);
    const mean = third.reduce((a, b) => a + b, 0) / third.length;
    assert.ok(Math.abs(mean / own[0] - 1) < 0.12, `${name}: ${own[0]} N at the nozzle, ${mean.toFixed(0)} N further down`);
    assert.ok(rows.filter((r) => r[0] === name).every((r) => +r[col('axis_temperature_K')] < 3700), name + ' is hotter than its chamber');
  }
  for (const [id, end] of [['launch', 36], ['booster', 37], ['ship', 40]]) {
    const s = F.smoke[id]; assert.ok(s, id + ' has no smoke');
    assert.ok((s.samples - 1) * s.every >= end - 1e-9, id + ' smoke stops before the chapter does');
    assert.equal(zlib.gunzipSync(Buffer.from(s.gz, 'base64')).length, 8 * s.n * s.samples);
    assert.ok(s.birth.length === s.n && s.kind.length === s.n && s.kg.every((m) => m > 0));
    const t = F.csv['smoke_' + id].trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
    assert.ok(t.every((r) => r.every(Number.isFinite) && r[1] < 190), id + ': the lattice flow ran into its speed limit');
  }
});
