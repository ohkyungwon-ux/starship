// Records the cinematic (index.html) frame by frame at 1920 x 1080 with a small caption overlay.
// Load it in the cinematic's page:  const m = await import('/video/record_cine.js');
//   m.recordFilm();   the whole film, all five chapters, in the order of video/film.js      -> f_00000.jpg ...
//   m.record();       the ship catch alone, 40 s, as used beside the CFD in cad/trajectory_grid.py
// Every frame is drawn at an exact timeline time through window.__cine and posted to the server's /__shot endpoint
// as p2_00000.jpg ... The numbers in the overlay are the animation's values, not flight data.
import * as film from './film.js';
const W = 1920, H = 1080, FPS = 30;
const FONT = 'Pretendard, "Malgun Gothic", "Noto Sans KR", "Segoe UI", sans-serif';
export const state = { recording: false, done: 0, total: 0, error: null, size: null };

function overlay(g, api, tail) {
  const s = api.state();
  const cap = (id) => { const e = document.getElementById(id); return e ? e.textContent.trim() : ''; };
  const top = g.createLinearGradient(0, 0, 0, 150); top.addColorStop(0, 'rgba(0,0,0,0.5)'); top.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = top; g.fillRect(0, 0, W, 150);
  const bot = g.createLinearGradient(0, H - 230, 0, H); bot.addColorStop(0, 'rgba(0,0,0,0)'); bot.addColorStop(1, 'rgba(0,0,0,0.62)');
  g.fillStyle = bot; g.fillRect(0, H - 230, W, 230);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillStyle = 'rgba(232,237,241,0.92)'; g.font = '600 24px ' + FONT;
  g.fillText('플립 · 포획 시퀀스', 60, 62);
  g.fillStyle = 'rgba(232,237,241,0.62)'; g.font = '400 20px ' + FONT;
  g.fillText('키프레임 연출 애니메이션 · 표시값은 연출값', 60, 92);
  g.textAlign = 'right'; g.fillStyle = 'rgba(232,237,241,0.92)'; g.font = '600 30px ' + FONT;
  g.fillText(tail ? '다중 노출' : 'T + ' + s.t.toFixed(1) + ' s', W - 60, 66);
  // caption
  g.textAlign = 'left'; g.fillStyle = '#ffffff'; g.font = '700 46px ' + FONT;
  g.fillText(tail ? '지나온 자리 전체' : cap('capTitle'), 60, H - 104);
  g.fillStyle = 'rgba(232,237,241,0.86)'; g.font = '400 26px ' + FONT;
  g.fillText(tail ? '원본 사진과 같은 구도에서, 각 순간의 자세를 겹쳐 봅니다.' : cap('capLine'), 60, H - 60);
  // readouts
  if (!tail) {
    const items = [['고도', Math.round(s.altitude) + ' m'], ['속력', Math.round(s.speed) + ' m/s']];
    let x = W - 60;
    g.textAlign = 'right';
    for (let i = items.length - 1; i >= 0; i--) {
      g.fillStyle = '#ffffff'; g.font = '700 40px ' + FONT; g.fillText(items[i][1], x, H - 66);
      g.fillStyle = 'rgba(232,237,241,0.66)'; g.font = '400 20px ' + FONT; g.fillText(items[i][0], x, H - 112);
      x -= 230;
    }
  }
}

// The film's overlay: what the page itself shows at this moment (chapter, mission time, caption, readouts).
function filmOverlay(g, api, f) {
  const text = (id) => document.getElementById(id).textContent.trim();
  const top = g.createLinearGradient(0, 0, 0, 150); top.addColorStop(0, 'rgba(0,0,0,0.5)'); top.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = top; g.fillRect(0, 0, W, 150);
  const bot = g.createLinearGradient(0, H - 230, 0, H); bot.addColorStop(0, 'rgba(0,0,0,0)'); bot.addColorStop(1, 'rgba(0,0,0,0.62)');
  g.fillStyle = bot; g.fillRect(0, H - 230, W, 230);
  g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.fillStyle = 'rgba(232,237,241,0.92)'; g.font = '600 24px ' + FONT; g.fillText('스타십 16차 비행', 60, 62);
  g.fillStyle = 'rgba(232,237,241,0.7)'; g.font = '400 20px ' + FONT; g.fillText(api.chapters[f.ch].sub, 60, 92);
  g.textAlign = 'right'; g.fillStyle = 'rgba(232,237,241,0.92)'; g.font = '600 34px ' + FONT;
  g.fillText(f.tail ? '다중 노출' : text('roT'), W - 60, 68);
  g.textAlign = 'left'; g.fillStyle = '#ffffff'; g.font = '700 46px ' + FONT;
  g.fillText(f.tail ? '지나온 자리 전체' : text('capTitle'), 60, H - 104);
  g.fillStyle = 'rgba(232,237,241,0.86)'; g.font = '400 26px ' + FONT;
  g.fillText(f.tail ? '우주선이 지나온 각 순간의 자세를 겹쳐 봅니다.' : text('capLine'), 60, H - 60);
  if (f.tail) return;
  api.drawFlow(g, 60, 132, 300, 430, { font: FONT });              // the solved air flow, during the two catches
  g.textBaseline = 'alphabetic';
  const engines = f.ch === 'ship' ? document.querySelectorAll('#lamps .on').length + '기' : text('roEng');
  [['엔진', engines], ['속도', text('roSpd') + ' ' + text('roSpdU')], ['고도', text('roAlt') + ' ' + text('roAltU')]].forEach(([name, value], i) => {
    const x = W - 60 - (i ? i * 230 - 70 : 0);
    g.textAlign = 'right';
    g.fillStyle = '#ffffff'; g.font = '700 40px ' + FONT; g.fillText(value, x, H - 66);
    g.fillStyle = 'rgba(232,237,241,0.66)'; g.font = '400 20px ' + FONT; g.fillText(name, x, H - 112);
  });
}

function fitStage(o, api) {
  const stage = document.getElementById('stage');
  stage.style.position = 'fixed'; stage.style.left = '0'; stage.style.top = '0';
  stage.style.width = W + 'px'; stage.style.height = H + 'px'; stage.style.zIndex = '50';
  api.pause(); api.setFrame(false); api.setGhosts('off'); api.setTele(false); api.setCam(o.cam || 'auto'); api.layout();
}

// The whole film. o.list: the frame numbers to draw (default: all), so that several pages can share the work.
export async function recordFilm(o = {}) {
  const api = window.__cine, gl = document.getElementById('view'), prefix = o.prefix || 'f_';
  const list = o.list || Array.from({ length: film.frames(api) }, (_, i) => i);
  Object.assign(state, { recording: true, done: 0, total: list.length, error: null });
  try {
    fitStage(o, api);
    await document.fonts.ready; await api.flowLoaded;
    const canvas = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return [c, c.getContext('2d')]; };
    const [still, sg] = canvas(), [out, g] = canvas();
    let held = '', chapter = '';
    for (const i of list) {
      const f = film.at(api, i), key = f.ch + ' ' + f.t + ' ' + f.tail;
      if (f.fade < 1 && key !== held) {                    // a frame that only holds or fades is not drawn again
        if (f.ch !== chapter) { api.setChapter(chapter = f.ch, f.t); api.setCam('auto'); api.setGhosts('off'); }
        if (f.tail) { api.setCam('photo'); api.setGhosts('all'); }
        api.seek(f.t); api.renderNow();
        state.size = [gl.width, gl.height];
        const bad = api.state().problems;
        if (bad.length) throw new Error('frame ' + i + ': ' + bad.join(', '));
        sg.drawImage(gl, 0, 0, W, H); filmOverlay(sg, api, f);
        held = key;
      }
      g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
      if (f.fade < 1) { g.globalAlpha = 1 - f.fade; g.drawImage(still, 0, 0); }
      if (f.cardUp > 0) {
        g.globalAlpha = f.cardUp; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
        g.fillStyle = '#ffffff'; g.font = '600 66px ' + FONT; g.fillText(f.card[0], W / 2, H / 2 - 10);
        g.fillStyle = 'rgba(232,237,241,0.72)'; g.font = '400 28px ' + FONT; g.fillText(f.card[1], W / 2, H / 2 + 50);
      }
      const r = await fetch('/__shot?name=' + prefix + String(i).padStart(5, '0'), { method: 'POST', body: out.toDataURL('image/jpeg', 0.94) });
      if (!r.ok) throw new Error('frame ' + i + ': ' + r.status);
      state.done++;
    }
  } catch (e) { state.error = String(e && e.message || e); }
  state.recording = false;
  return state;
}

export async function record(o = {}) {
  const api = window.__cine;
  const from = o.from || 0, to = o.to === undefined ? 40 : o.to, prefix = o.prefix || 'p2_', tail = o.tail === undefined ? 3 : o.tail;
  const gl = document.getElementById('view');
  fitStage(o, api);
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const g = out.getContext('2d');
  const n = Math.round((to - from) * FPS), nt = Math.round(tail * FPS);
  Object.assign(state, { recording: true, done: 0, total: n + nt, error: null });
  const post = async (i) => {
    const r = await fetch('/__shot?name=' + prefix + String(i).padStart(5, '0'), { method: 'POST', body: out.toDataURL('image/jpeg', 0.94) });
    if (!r.ok) throw new Error('frame ' + i + ': ' + r.status);
    state.done++;
  };
  try {
    for (let i = 0; i < n; i++) {
      api.seek(from + i / FPS); api.renderNow();
      if (i === 0) state.size = [gl.width, gl.height];
      g.drawImage(gl, 0, 0, W, H);
      overlay(g, api, false);
      await post(i);
    }
    if (nt > 0) {                      // closing shot: the photograph's framing with every exposure shown
      api.setCam('photo'); api.setGhosts('all'); api.seek(to); api.renderNow();
      g.drawImage(gl, 0, 0, W, H);
      overlay(g, api, true);
      for (let i = 0; i < nt; i++) await post(n + i);
    }
  } catch (e) { state.error = String(e && e.message || e); }
  state.recording = false;
  return state;
}
