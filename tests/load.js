// Runs the choreography sources outside the browser, with just enough of THREE for them to work.
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  copy(v) { return this.set(v.x, v.y, v.z); }
}
class Quaternion {
  constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; }
  setFromAxisAngle(a, ang) { const s = Math.sin(ang / 2); this.x = a.x * s; this.y = a.y * s; this.z = a.z * s; this.w = Math.cos(ang / 2); return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  multiply() { return this; }
}
module.exports = function load() {
  const src = ['00_core.js', '05_choreo.js', '06_booster_choreo.js', '07_flight_choreo.js'].map((f) => fs.readFileSync(path.join(root, 'src', f), 'utf8')).join('\n');
  return new Function('THREE', src + '\nreturn { C, ship: createChoreo({}), booster: createBoosterChoreo({}), launch: createLaunchChoreo(), staging: createStagingChoreo(), entry: createEntryChoreo(), missionClock };')({ Vector3, Quaternion });
};
module.exports.root = root;
