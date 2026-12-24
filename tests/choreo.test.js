// node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const load = require('./load.js');

const { C, booster } = load();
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
  assert.ok(Math.abs(p.pos.y + B.catchPinY - C.ARM_TOP_Y) < 0.02);
  assert.ok(Math.abs(p.pos.x - C.CATCH.x) < 0.05);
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
      assert.ok(Math.hypot(p.pos.x - q.x, p.pos.y - q.y) < 230 / 60, 'jump at ' + t);
      assert.ok(Math.abs(p.angle - q.a) < 0.5 * DEG, 'snap at ' + t);
      assert.ok(p.pos.y <= q.y + 0.05, 'climbs at ' + t);
    }
    q = { x: p.pos.x, y: p.pos.y, a: p.angle };
  });
});

test('engines go 0, 13, 3, 0', () => {
  assert.equal(at(T.IGNITE - 0.1).lit, 0);
  assert.equal(at((T.IGNITE + T.DOWN) / 2).lit, 13);
  assert.equal(at((T.DOWN + T.CATCH) / 2).lit, 3);
  assert.equal(at(T.CUTOFF + 0.1).lit, 0);
});

test('hull clears the arms, which are shut under the fins before contact', () => {
  every(1 / 30, (p, t) => {
    const base = p.pos.y - B.length / 2;
    if (base > C.ARM_TOP_Y || t > T.CATCH) return;                         // tail still above the arms
    const deg = C.ARM.openDeg * (1 - p.arms) * DEG;
    const inner = C.ARM.closedInnerZ + 0.8 + (p.pos.x - 7) * Math.tan(deg) - 0.8 / Math.cos(deg);
    assert.ok(inner >= B.radius + 0.4, 'gap ' + inner + ' at ' + t);
  });
  assert.ok(at(T.CATCH - 1).arms > 0.99);
});

test('times outside the chapter are clamped, and phases are in order', () => {
  assert.deepEqual([at(-5).pos.y, at(99).t], [at(0).pos.y, T.END]);
  const seen = [];
  every(1 / 30, (p) => { if (seen[seen.length - 1] !== p.phase) seen.push(p.phase); });
  assert.deepEqual(seen, booster.phases.map((x) => x.id));
});
