// ─────────────────────────────────────────────────────────────────────────────
// 08_telemetry.js — every number of a chapter, at any moment.
//
//   createTelemetry(id, choreo, clock, cfd) -> { columns, row(t), rows(fps), csv(fps) }
//
// One source for the page's downloads and for tools/simulate.js. `columns` is a
// list of { key, unit, kind, label }; row(t) is an object with those keys, or
// null where a figure has no meaning in that chapter. kind says what a column is:
//   scene     the animation's own value (a computed path in the launch chapter)
//   derived   worked out from scene values: accelerations, Mach, dynamic pressure
//   estimate  rests on an assumed mass (MASS below), which SpaceX does not publish
//   cfd       interpolated between solved states (09_cfd_data.js), catches only
// ─────────────────────────────────────────────────────────────────────────────

// kg. The launch integrates its own mass; the two catches use one figure each. Assumed, not published.
const MASS = { booster: 300e3, ship: 120e3 };

// International Standard Atmosphere up to 86 km: density (kg/m3), speed of sound (m/s), pressure (Pa)
function standardAir(h) {
  const B = [[0, 288.15, -6.5e-3], [11e3, 216.65, 0], [20e3, 216.65, 1e-3], [32e3, 228.65, 2.8e-3], [47e3, 270.65, 0], [51e3, 270.65, -2.8e-3], [71e3, 214.65, -2e-3], [84852, 186.946, 0]];
  const R = 287.053, G = 9.80665;
  if (!(h < 86e3)) return null;
  const z = 6356766 * Math.max(h, 0) / (6356766 + Math.max(h, 0));               // geopotential height
  let p = 101325, i = 0;
  const across = (p0, T0, L, dz) => (L ? p0 * Math.pow(T0 / (T0 + L * dz), G / (R * L)) : p0 * Math.exp(-G * dz / (R * T0)));
  while (i + 1 < B.length && z > B[i + 1][0]) { p = across(p, B[i][1], B[i][2], B[i + 1][0] - B[i][0]); i++; }
  const T = B[i][1] + B[i][2] * (z - B[i][0]);
  p = across(p, B[i][1], B[i][2], z - B[i][0]);
  return { rho: p / (R * T), a: Math.sqrt(1.4 * R * T), p };
}

function createTelemetry(id, choreo, clock, cfd) {
  const END = choreo.duration, G0 = 9.80665, D = 180 / Math.PI;
  const isShip = id === 'ship', isBooster = id === 'booster', caught = isShip || isBooster;
  const hasBooster = id === 'launch' || id === 'staging' || isBooster;
  const pose = choreo.newPose(), before = choreo.newPose(), after = choreo.newPose();
  const col = (key, unit, kind, label) => ({ key, unit, kind, label });
  const columns = [
    col('t', 's', 'scene', '장 안의 시각'), col('mission', 's', 'scene', '이륙 뒤 시각'), col('phase', '', 'scene', '단계'),
    col('x', 'm', 'scene', '위치 x (바다 쪽)'), col('y', 'm', 'scene', '위치 y (위)'), col('z', 'm', 'scene', '위치 z (남쪽)'),
    col('altitude', 'm', 'scene', '고도'), col('vx', 'm/s', 'scene', '속도 x'), col('vy', 'm/s', 'scene', '속도 y'), col('speed', 'm/s', 'scene', '속력'),
    col('ax', 'm/s2', 'derived', '가속도 x'), col('ay', 'm/s2', 'derived', '가속도 y'), col('felt', 'g', 'derived', '기체가 느끼는 가속도'),
    col('nose', 'deg', 'scene', '기수 방향 (수평 기준)'), col('rate', 'deg/s', 'scene', '회전 속도'), col('aoa', 'deg', 'derived', '진행 방향과 기수 사이 각'), col('gimbal', 'deg', 'scene', '노즐 꺾임각'),
    col('mach', '', 'derived', '마하 수'), col('q', 'Pa', 'derived', '동압'), col('rho', 'kg/m3', 'derived', '공기 밀도'),
    col('lit', '', 'scene', '켜진 엔진 수'),
  ];
  if (hasBooster) for (let i = 1; i <= 33; i++) columns.push(col('b' + String(i).padStart(2, '0'), '0-1', 'scene', '부스터 엔진 ' + i + (i <= 3 ? ' (가운데)' : i <= 13 ? ' (중간 고리)' : ' (바깥 고리)')));
  if (!hasBooster || id === 'staging') for (let i = 1; i <= 6; i++) columns.push(col('s' + i, '0-1', 'scene', '우주선 엔진 ' + i + (i <= 3 ? ' (가운데)' : ' (진공용)')));
  if (hasBooster) for (let i = 1; i <= 3; i++) columns.push(col('fin' + i, 'deg', 'scene', '그리드 핀 ' + i));
  else columns.push(col('flapFwd', 'deg', 'scene', '앞 플랩'), col('flapAft', 'deg', 'scene', '뒤 플랩'));
  if (caught) columns.push(col('armOpen', 'deg', 'scene', '팔 벌림각'), col('pinGap', 'm', 'scene', '받침과 레일의 높이 차'), col('offset', 'm', 'scene', '포획점까지 수평 거리'));
  if (caught || id === 'launch') columns.push(col('mass', 'kg', 'estimate', '질량'), col('force', 'N', 'estimate', '중력 말고 필요한 힘'));
  if (caught) columns.push(col('cfdDrag', 'N', 'cfd', '흐름 방향의 힘 (양수는 항력, 음수는 엔진 분사가 꼬리 쪽 공기를 끌어내는 흡입)'), col('cfdSide', 'N', 'cfd', '옆힘 (흐름에 수직)'), col('cfdCd', '', 'cfd', '항력 계수 (엔진이 꺼져 있을 때만)'));

  const states = caught && cfd && cfd[id] ? cfd[id].states : null;
  const solved = (t, k) => {                                                      // linear between solved states, blank outside them
    if (!states || t < states[0].t || t > states[states.length - 1].t) return null;
    let i = 1; while (i < states.length - 1 && t > states[i].t) i++;
    const a = states[i - 1], b = states[i], f = (t - a.t) / (b.t - a.t);
    return a[k] === null || b[k] === null ? null : a[k] + (b[k] - a[k]) * f;
  };

  function row(t) {
    const p = choreo.sample(t, pose), h = 1 / 60, t0 = Math.max(0, t - h), t1 = Math.min(END, t + h);
    choreo.sample(t0, before); choreo.sample(t1, after);
    const moving = id !== 'entry';                                                // chapter 4 runs time at several speeds: no accelerations there
    const ax = moving ? (after.vel.x - before.vel.x) / (t1 - t0) : null, ay = moving ? (after.vel.y - before.vel.y) / (t1 - t0) : null;
    const held = id === 'launch' && t < C.FLIGHT.LAUNCH.LIFTOFF;
    const air = standardAir(p.altitude), speed = p.speed;
    const r = {
      t, mission: clock(t), phase: p.phase, x: p.pos.x, y: p.pos.y, z: p.pos.z, altitude: p.altitude, vx: p.vel.x, vy: p.vel.y, speed, ax, ay,
      felt: moving ? Math.hypot(ax, ay + G0) / G0 : null,
      nose: p.angle * D, rate: id === 'entry' ? null : p.angRate * D,
      aoa: moving && speed > 0.5 ? Math.acos(clamp((p.vel.x * Math.cos(p.angle) + p.vel.y * Math.sin(p.angle)) / speed, -1, 1)) * D : null, gimbal: (p.gimbal || 0) * D,
      mach: air ? speed / air.a : null, q: air ? 0.5 * air.rho * speed * speed : null, rho: air ? air.rho : null,
      lit: p.lit === undefined ? p.throttle.filter((v) => v > 0.005).length : p.lit,
    };
    if (hasBooster) for (let i = 0; i < 33; i++) r['b' + String(i + 1).padStart(2, '0')] = i < 3 ? p.throttle[i] : i < 13 ? p.mid[i - 3] : p.outer || 0;
    if (!hasBooster || id === 'staging') { const e = id === 'staging' ? p.ship : p; for (let i = 0; i < 6; i++) r['s' + (i + 1)] = i < 3 ? e.throttle[i] : e.vac || 0; }
    if (hasBooster) for (let i = 0; i < 3; i++) r['fin' + (i + 1)] = (p.fins ? p.fins[i] : 0) * D;
    else { r.flapFwd = (isShip ? p.flaps.fwd : p.flapFwd) * D; r.flapAft = (isShip ? p.flaps.aft : p.flapAft) * D; }
    if (caught) {
      const pin = isShip ? C.SHIP.catchPinY : C.BOOSTER.catchPinY, homeX = (isShip ? C.TOWER_A.x : C.TOWER_B.x) + C.CATCH.x;
      r.armOpen = C.ARM.openDeg * (1 - p.arms); r.pinGap = p.pos.y + pin * Math.sin(p.angle) - C.ARM_TOP_Y; r.offset = p.pos.x - homeX;
      r.cfdDrag = solved(t, 'dragN'); r.cfdSide = solved(t, 'sideN'); r.cfdCd = solved(t, 'cd');
    }
    if (caught || id === 'launch') { r.mass = id === 'launch' ? choreo.massAt(t) : MASS[id]; r.force = held ? r.mass * G0 : r.mass * Math.hypot(ax, ay + G0); }
    return r;
  }
  const rows = (fps) => Array.from({ length: Math.round(END * fps) + 1 }, (_, i) => row(Math.min(END, i / fps)));
  const text = (v) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : String(Number(Math.abs(v) >= 1000 ? v.toFixed(1) : v.toPrecision(6))));
  function csv(fps) {
    const out = ['# 스타십 16차 비행 연출 시뮬레이터의 값입니다. 실제 비행 기록이 아닙니다. 열의 뜻과 종류는 data/columns.csv에 있습니다.',
      columns.map((c) => c.key + (c.unit && c.unit !== '0-1' ? '_' + c.unit.replace('/', 'p') : '')).join(',')];
    for (const r of rows(fps)) out.push(columns.map((c) => text(r[c.key])).join(','));
    return out.join('\n') + '\n';
  }
  return { columns, row, rows, csv };
}
