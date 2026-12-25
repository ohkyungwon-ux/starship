// ─────────────────────────────────────────────────────────────────────────────
// 86_booster_panel.js — chapter 3's instrument panel.
//
//   createBoosterPanel(root, choreo, onSeek) -> { paint(pose), redraw() }
//
// Like the ship's panel, it only reports the animation's own values. It fills
// `root` (an empty <aside class="tele">) and reuses that panel's styles.
// ─────────────────────────────────────────────────────────────────────────────

function createBoosterPanel(root, choreo, onSeek) {
  const B = C.BOOSTER, T = B.T, END = T.END, N = 600;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#ccc';
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const signed = (v, d) => { const s = Math.abs(v).toFixed(d); return Number(s) === 0 ? s : (v > 0 ? '+' : '−') + s; };

  // geometry of the catch, from the same constants the models are built from
  const armOpen = (p) => C.ARM.openDeg * (1 - p.arms);
  const pinGap = (p) => p.pos.y + B.catchPinY * Math.sin(p.angle) - C.ARM_TOP_Y;

  // ── the whole chapter, sampled once for the charts ──
  const curve = {};
  for (const k of ['alt', 'sink', 'lean', 'lit', 'arm', 'pin']) curve[k] = new Float32Array(N + 1);
  {
    const p = choreo.newPose();
    for (let i = 0; i <= N; i++) {
      choreo.sample(i / N * END, p);
      curve.alt[i] = p.altitude; curve.sink[i] = -p.vel.y; curve.lean[i] = p.angle / DEG - 90; curve.lit[i] = p.lit;
      curve.arm[i] = armOpen(p) / C.ARM.openDeg; curve.pin[i] = clamp(pinGap(p) / 60, 0, 1);
    }
  }

  // ── building blocks ──
  const charts = [];
  const section = (title) => {
    const s = el('section'), h = el('h3', '', title + ' '), state = el('span');
    h.appendChild(state); s.appendChild(h); root.appendChild(s);
    return { s, state };
  };
  const row = (s, label) => { const d = el('div', 'kv'), b = el('b', '', '–'); d.append(el('span', '', label), b); s.appendChild(d); return b; };
  const chart = (s, lines, lo, hi) => { const d = el('div', 'chart'), cv = el('canvas'); d.append(cv, el('i')); s.appendChild(d); charts.push({ cv, lines, lo, hi }); };
  const legend = (s, text) => s.appendChild(el('p', 'legend', text));

  // ── sequence: press a step to go to it ──
  const seq = section('제어 시퀀스');
  const STEPS = [
    [0, '무동력 하강', '그리드 핀으로 자세를 잡으며 낙하'],
    [T.IGNITE, '13기 점화', '가운데 3기와 안쪽 고리 10기'],
    [T.ENGINE_OUT, '가운데 1기 꺼짐', '중계 엔진 표시등에서 T+6:09쯤 · 12기로 계속'],
    [T.DOWN, '5기로 전환', '가운데 2기와 중간 고리 3기 (공식 사진과 같은 배치)'],
    [15.0, '타워 쪽으로 이동', '바다 쪽에서 두 팔 사이로 들어감'],
    [T.CATCH - 3.0, '팔 닫기', '핀 아래로 레일이 들어옴'],
    [T.PAIR_OFF, '3기로 전환', '중간 고리 2기 정지'],
    [T.CATCH, '접촉', '두 핀의 받침이 레일에 닿음'],
    [T.CUTOFF, '모두 정지', '팔에 실린 뒤'],
  ];
  const list = el('ol', 'seq'); seq.s.appendChild(list);
  const items = STEPS.map(([at, name, why]) => {
    const li = el('li'), b = el('button'); b.type = 'button';
    b.append(el('time', '', at.toFixed(1) + 's'), el('b', '', name), el('small', '', why));
    b.addEventListener('click', () => onSeek(at + 0.02));
    li.appendChild(b); list.appendChild(li);
    return li;
  });

  // ── engines ──
  const eng = section('엔진');
  const box = el('div', 'inset plan'), map = el('canvas');
  map.setAttribute('role', 'img'); map.setAttribute('aria-label', '아래에서 본 엔진 33기의 배치. 켜진 엔진이 밝게 표시됩니다.');
  box.append(map, el('span', '', '아래에서 본 모습')); eng.s.appendChild(box);
  const rCentre = row(eng.s, '가운데 3기'), rMid = row(eng.s, '안쪽 고리 10기'), rGim = row(eng.s, '짐벌 꺾임각');
  chart(eng.s, [['lit', '--flame']], 0, 14);
  legend(eng.s, '켜진 엔진 수, 0–14기. 바깥 고리 20기는 착륙에 쓰지 않습니다.');

  // ── fins ──
  const fin = section('그리드 핀');
  const rFin = ['핀 1 (팔 쪽)', '핀 2 (팔 쪽)', '핀 3 (바다 쪽)'].map((n) => row(fin.s, n));

  // ── tower ──
  const tow = section('포획탑');
  const rArm = row(tow.s, '팔 벌림각 (좌 · 우)'), rPin = row(tow.s, '받침 아랫면 − 레일 윗면'), rOff = row(tow.s, '포획점까지 수평 거리');
  chart(tow.s, [['pin', '--flame'], ['arm', '--steel']], 0, 1);
  const lg = el('p', 'legend'); lg.append(el('u', '', '팔 벌림각 0–' + C.ARM.openDeg + '°'), el('u', 'k-flame', '받침–레일 높이차 0–60 m')); tow.s.appendChild(lg);

  // ── attitude and speed ──
  const flt = section('자세와 속도');
  const rAlt = row(flt.s, '고도 (노즐 끝)'); chart(flt.s, [['alt', '--steel']], 0, 2000);
  const rSink = row(flt.s, '낙하 속도'); chart(flt.s, [['sink', '--flame']], -10, 220);
  const rLean = row(flt.s, '기울기 (수직 기준)'); chart(flt.s, [['lean', '--cool']], -20, 20);

  // ── figures ──
  const ref = section('제원');
  const dl = el('dl', 'spec');
  [['항목', '공개값', '이 장면'], ['길이', '72.3 m', B.length + ' m'], ['지름', '9 m', 2 * B.radius + ' m'], ['엔진', '33', '33'], ['그리드 핀', '3', '3'], ['핀 크기 *', '–', B.finSpan + ' × ' + B.finWidth + ' m'],
    ['착륙 연소 *', '–', '13 → 12 → 5 → 3기'], ['받침 높이 (노즐 끝 기준) *', '–', (B.length / 2 + B.catchPinY).toFixed(1) + ' m']].forEach((r, i) => {
    dl.append(el('dt', i ? '' : 'hd', r[0]), el('dd', i ? '' : 'hd', r[1]), el('dd', i ? '' : 'hd', r[2]));
  });
  ref.s.appendChild(dl);
  legend(ref.s, '* 표는 공개된 수치를 찾지 못해 연출로 정한 값입니다. 핀 크기와 높이는 실물 사진에서 지름 9 m를 자로 삼아 잰 추정값입니다.');
  // ── the booster measured piece by piece (docs/dimensions.md) ──
  const cut = section('구간별 크기 대조'), dl2 = el('dl', 'spec sizes');
  const H = B.length / 2, m = (v, d) => v.toFixed(d === undefined ? 1 : d) + ' m';
  [['구간', '사진', '공개 측정', '이 장면'], ['전체 (노즐 포함)', '72–73 m', '72.3 m', m(B.length)], ['분리부 트러스', '약 3 m', '4.0 m', m(H - B.hullTopY)],
    ['핀 길이', '3.8 m', '3.9 m', m(B.finSpan)], ['핀 폭', '3.4 m', '3.5 m', m(B.finWidth)], ['핀 두께', '0.4 m', '0.5 m', m(B.finDepth)], ['핀 높이 (위에서)', '6.6 m', '6.9 m', m(H - B.finY)],
    ['낮은 덮개 위끝', '27 m', '28.8 m', m(H - 7.6)], ['검은 꼬리', '4.8 m', '4.95 m', '4.95 m'], ['바깥 노즐 폭', '9.9 m', '10.1 m', m(2 * (4.3 + 0.65))]].forEach((r, i) => {
    r.forEach((v, k) => dl2.append(el(k ? 'dd' : 'dt', i ? '' : 'hd', v)));
  });
  cut.s.appendChild(dl2);
  legend(cut.s, '사진은 지름 9 m를 자로 삼아 잰 값이라 올려다본 각도만큼 오차가 있습니다. 공개 측정은 SpaceX가 아니라 동호인이 사진으로 잰 자료입니다.');
  root.appendChild(el('p', 'note', '그래프는 0–' + END + '초 전체이고 흰 선이 지금입니다. 점화에서 접촉까지의 25초는 SpaceX가 공개한 시각표를 따랐고, 고도, 속도, 기울기는 연출값이며 실제 비행 자료가 아닙니다.'));

  // ── drawing ──
  function surface(cv) {
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    const d = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * d); cv.height = Math.round(h * d);
    const g = cv.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
    return { g, w, h };
  }
  function drawCharts() {
    let ok = true;
    for (const c of charts) {
      const s = surface(c.cv);
      if (!s) { ok = false; continue; }
      const { g, w, h } = s, Y = (v) => h - 3 - (clamp(v, c.lo, c.hi) - c.lo) / (c.hi - c.lo) * (h - 6);
      g.strokeStyle = css('--line'); g.lineWidth = 1;
      choreo.phases.forEach((ph) => { if (!ph.t) return; const x = Math.round(ph.t / END * w) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); });
      if (c.lo < 0) { g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke(); g.setLineDash([]); }
      for (const [key, color] of c.lines) {
        g.strokeStyle = css(color); g.lineWidth = 1.5; g.beginPath();
        for (let i = 0; i <= N; i += 2) { const x = i / N * w, y = Y(curve[key][i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
        g.stroke();
      }
    }
    return ok;
  }
  let mapKey = '';
  function drawMap(p) {
    const key = [map.clientWidth, ...p.throttle.map((v) => v.toFixed(2)), ...p.mid.map((v) => v.toFixed(2))].join();
    if (key === mapKey) return;
    const s = surface(map);
    if (!s) return;
    mapKey = key;
    const { g, w, h } = s, k = (h - 14) / 10.4, flame = css('--flame'), line = css('--muted');
    g.translate(w / 2, h / 2);
    g.strokeStyle = line; g.lineWidth = 1; g.beginPath(); g.arc(0, 0, 4.9 * k, 0, 6.2832); g.stroke();
    const dot = (n, r, off, level) => {
      for (let i = 0; i < n; i++) {
        const a = (i / n + off) * 6.2832, v = level(i);
        g.beginPath(); g.arc(r * k * Math.cos(a), r * k * Math.sin(a), 0.56 * k, 0, 6.2832);
        g.globalAlpha = 1; g.strokeStyle = line; g.stroke();
        if (v > 0.005) { g.globalAlpha = 0.35 + 0.65 * v; g.fillStyle = flame; g.fill(); }
      }
      g.globalAlpha = 1;
    };
    dot(3, 1.1, 0.5, (i) => p.throttle[i]);
    dot(10, 2.5, 0.05, (i) => p.mid[i]);
    dot(20, 4.3, 0.025, () => 0);
  }

  let drawn = false, now = -1;
  function paint(p) {
    if (!drawn) drawn = drawCharts();
    const t = p.t, pct = (v) => (v > 0.005 ? '연소 ' + Math.round(v * 100) + '%' : t < T.IGNITE + 1 ? '대기' : '정지');
    root.style.setProperty('--ph', (t / END * 100).toFixed(2) + '%');
    let k = 0;
    for (let i = 0; i < STEPS.length; i++) if (t >= STEPS[i][0]) k = i;
    if (k !== now) { now = k; items.forEach((li, i) => { li.classList.toggle('is-now', i === k); li.classList.toggle('is-done', i < k); }); }
    put(seq.state, STEPS[k][1]);
    put(eng.state, p.lit ? p.lit + '기 연소' : t < T.IGNITE ? '점화 전' : '정지');
    drawMap(p);
    put(rCentre, pct(Math.max(...p.throttle))); put(rMid, pct(Math.max(...p.mid))); put(rGim, signed(p.gimbal / DEG, 1) + '°');
    put(fin.state, t < 14 ? '자세 제어' : t < 22 ? '움직임 줄임' : '수평 고정');
    rFin.forEach((r, i) => put(r, signed(p.fins[i] / DEG, 1) + '°'));
    const open = armOpen(p), gap = pinGap(p);
    put(tow.state, t >= T.CATCH ? '하중 지지' : p.arms > 0.98 ? '닫힘 · 접촉 대기' : p.arms > 0.02 ? '닫는 중' : '개방 대기');
    put(rArm, open.toFixed(1) + '° · ' + open.toFixed(1) + '°');
    put(rPin, t >= T.CATCH ? '0.0 m · 닿음' : signed(gap, 1) + ' m');
    put(rOff, Math.abs(p.pos.x - C.TOWER_B.x - C.CATCH.x).toFixed(1) + ' m');
    put(rAlt, Math.round(p.altitude) + ' m'); put(rSink, signed(-p.vel.y, 1).replace('+', '') + ' m/s'); put(rLean, signed(p.angle / DEG - 90, 1) + '°');
  }
  return { paint, redraw() { drawn = false; mapKey = ''; } };
}
