// ─────────────────────────────────────────────────────────────────────────────
// 88_flow_panel.js — the solved air flow, beside the picture during the catches.
//
//   createFlowPanel(cfd) -> { ready(id, t), at(id, t), draw(g, id, pose, x, y, w, h, opts) }
//
// What it shows: the speed of the air relative to the vehicle, on the plane
// through its long axis, turned to the attitude it has in the picture. Each
// solved state is a steady RANS result; between two of them the pictures are
// blended, which is display, not a solution. Nothing here acts on the motion.
// Colour is one hue from dark (still) to light (fast), with its scale beside it.
// ─────────────────────────────────────────────────────────────────────────────
function createFlowPanel(cfd) {
  const RAMP = [[13, 22, 33], [16, 52, 86], [28, 92, 148], [73, 146, 203], [150, 203, 238], [238, 248, 255]];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const f = i / 255 * (RAMP.length - 1), k = Math.min(RAMP.length - 2, Math.floor(f));
    for (let c = 0; c < 3; c++) lut[3 * i + c] = Math.round(lerp(RAMP[k][c], RAMP[k + 1][c], f - k));
  }
  const sets = {}, wait = [];
  for (const [id, s] of Object.entries(cfd || {})) {
    const nx = s.box[1] - s.box[0] + 1, nz = s.box[3] - s.box[2] + 1, img = new Image(), set = sets[id] = { ...s, nx, nz, maps: null, shown: -1 };
    wait.push(new Promise((done) => {
      img.onerror = done;
      img.onload = () => {
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
        const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
        set.maps = s.tiles.map((_, k) => { const d = g.getImageData(k * nx, 0, nx, nz).data, out = new Uint8Array(nx * nz); for (let i = 0; i < out.length; i++) out[i] = d[4 * i]; return out; });
        set.cv = document.createElement('canvas'); set.cv.width = nx; set.cv.height = nz; set.g = set.cv.getContext('2d'); set.px = set.g.createImageData(nx, nz);
        done();
      };
      img.src = s.png;
    }));
  }
  const bracket = (s, l, t) => {                            // the two solved moments around t
    if (t < l[0] || t > l[l.length - 1]) return null;
    let i = 1; while (i < l.length - 1 && t > l[i]) i++;
    return { s, a: i - 1, b: i, f: clamp01((t - l[i - 1]) / (l[i] - l[i - 1])) };
  };
  const span = (id, t) => {
    const s = sets[id]; if (!s || !s.maps) return null;
    return bracket(s, s.tiles, t);
  };
  function at(id, t) {                                      // forces and wind, linear between solved states
    const s = sets[id], k = s && bracket(s, s.times || (s.times = s.states.map((q) => q.t)), t); if (!k) return null;
    const A = k.s.states[k.a], B = k.s.states[k.b], mix = (n) => lerp(A[n], B[n], k.f);
    return { dragN: mix('dragN'), sideN: mix('sideN'), speed: mix('speed'), wind: [lerp(A.wind[0], B.wind[0], k.f), lerp(A.wind[1], B.wind[1], k.f)] };
  }

  // Along the wind: positive is drag; negative means that the jets pull the air at the base away harder than the wind pushes.
  // hull outline in vehicle axes (x, z): the ship's nose is an ogive, the booster is a plain tube
  function outline(g, id, px) {
    const R = 4.5, half = id === 'ship' ? C.SHIP.length / 2 : C.BOOSTER.length / 2;
    g.beginPath(); g.moveTo(-R * px, half * px); g.lineTo(-R * px, (id === 'ship' ? -half + 15 : -half) * px);
    if (id === 'ship') for (let i = 1; i <= 24; i++) { const u = i / 12 - 1, z = half - 15 + 15 * (1 - Math.abs(u)); g.lineTo(R * Math.sign(u) * Math.pow(Math.abs(u), 0.5) * px, -z * px); }
    else g.lineTo(R * px, -half * px);
    g.lineTo(R * px, half * px); g.closePath();
  }

  // opts: { font, title, note }. Returns false when there is nothing solved for this moment.
  function draw(g, id, pose, x, y, w, h, opts) {
    const k = span(id, pose.t), now = at(id, pose.t); if (!k || !now) return false;
    const small = !!(opts && opts.small);                    // a phone: fewer words, so that they can be read
    const { s } = k, u = w / (small ? 172 : 280), font = (opts && opts.font) || 'sans-serif';
    const key = k.a + k.f;
    if (s.shown !== key) {
      const A = s.maps[k.a], B = s.maps[k.b], d = s.px.data, fb = Math.round(k.f * 256), fa = 256 - fb;
      for (let i = 0; i < A.length; i++) { const v = (A[i] * fa + B[i] * fb) >> 8; d[4 * i] = lut[3 * v]; d[4 * i + 1] = lut[3 * v + 1]; d[4 * i + 2] = lut[3 * v + 2]; d[4 * i + 3] = 255; }
      s.g.putImageData(s.px, 0, 0); s.shown = key;
    }
    g.save();
    g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.fillStyle = 'rgba(9,12,15,0.86)'; g.fillRect(x, y, w, h);
    // the picture: a window on the field, the vehicle in its true attitude
    const top = 46 * u, foot = 64 * u, ph = h - top - foot, half = id === 'ship' ? 36 : 48, px = ph / (2 * half);
    g.save();
    g.beginPath(); g.rect(x + 10 * u, y + top, w - 20 * u, ph); g.clip();
    g.fillStyle = 'rgb(' + RAMP[0].join(',') + ')'; g.fillRect(x, y + top, w, ph);
    g.translate(x + w / 2, y + top + ph / 2); g.rotate(Math.PI / 2 - pose.angle);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(s.cv, (s.box[0] - 0.5) * px, -(s.box[3] + 0.5) * px, s.nx * px, s.nz * px);
    outline(g, id, px); g.fillStyle = '#2b323a'; g.fill(); g.strokeStyle = '#e8edf1'; g.lineWidth = 1.2 * u; g.stroke();
    g.restore();
    // which way the air comes from, as an arrow in the corner of the window
    if (now.speed > 1) {
      const c = Math.sin(pose.angle), n = Math.cos(pose.angle), wx = now.wind[0] * c + now.wind[1] * n, wy = -now.wind[0] * n + now.wind[1] * c, L = 13 * u, ax = x + 32 * u, ay = y + top + 24 * u;
      const a = Math.atan2(-wy, wx);
      g.strokeStyle = '#ffffff'; g.lineWidth = 2 * u; g.beginPath();
      g.moveTo(ax - L * Math.cos(a), ay - L * Math.sin(a)); g.lineTo(ax + L * Math.cos(a), ay + L * Math.sin(a));
      for (const q of [2.6, -2.6]) { g.moveTo(ax + L * Math.cos(a), ay + L * Math.sin(a)); g.lineTo(ax + L * Math.cos(a) + 7 * u * Math.cos(a + q), ay + L * Math.sin(a) + 7 * u * Math.sin(a + q)); }
      g.stroke();
    }
    g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.fillStyle = '#e8edf1'; g.font = '600 ' + 13 * u + 'px ' + font; g.fillText(small ? 'CFD 흐름' : '공기 흐름 (CFD)', x + 10 * u, y + 19 * u);
    g.fillStyle = 'rgba(232,237,241,0.72)'; g.font = '400 ' + 11 * u + 'px ' + font; if (!small) g.fillText('기체에 대한 속도, 가운데 단면', x + 10 * u, y + 36 * u);
    g.textAlign = small ? 'left' : 'right'; g.fillStyle = '#e8edf1'; g.font = '600 ' + 13 * u + 'px ' + font; g.fillText((now.dragN >= 0 ? '항력 ' : '분사 흡입 ') + Math.round(Math.abs(now.dragN) / 1000).toLocaleString('en-US') + ' kN', small ? x + 10 * u : x + w - 10 * u, y + (small ? 36 : 19) * u);
    // colour scale
    const by = y + h - foot + 12 * u, bx = x + 10 * u, bw = w - 20 * u;
    for (let i = 0; i < 64; i++) { const v = Math.round(i / 63 * 255); g.fillStyle = `rgb(${lut[3 * v]},${lut[3 * v + 1]},${lut[3 * v + 2]})`; g.fillRect(bx + bw * i / 64, by, bw / 64 + 0.6, 6 * u); }
    g.fillStyle = 'rgba(232,237,241,0.72)'; g.font = '400 ' + 11 * u + 'px ' + font;
    g.textAlign = 'left'; g.fillText('0', bx, by + 19 * u); g.textAlign = 'center'; if (!small) g.fillText(String(Math.round(s.top / 2)), bx + bw / 2, by + 19 * u); g.textAlign = 'right'; g.fillText(Math.round(s.top) + ' m/s 이상', bx + bw, by + 19 * u);
    g.textAlign = 'left'; g.fillText(small ? s.tiles.length + '개 시점, 사이는 보간' : '정상 RANS ' + s.tiles.length + '개 시점, 사이는 보간. 궤적에는 영향 없음', bx, by + 37 * u, bw);
    g.restore();
    return true;
  }
  return { draw, at, ready: (id, t) => !!span(id, t), loaded: Promise.all(wait) };
}
