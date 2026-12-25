// Sound for the video: the cinematic's own procedural soundtrack (src/70_audio.js), rendered offline for the timeline
// that video/record_cine.js records, and posted to the server's /__shot endpoint as a 16-bit mono WAV.
// Load it in the cinematic's page:  const m = await import('/video/record_audio.js');
//   await m.recordFilm();   the whole film, in the order of video/film.js   -> film_audio.wav
//   await m.record();       the ship catch alone                            -> cine_audio.wav
//
// The film's sound code runs unchanged. It is given an OfflineAudioContext in place of the live one and is fed, at
// every frame time, the state the film itself would have at that moment: the vehicle's pose and the camera of the
// recorded cut. So the wind, the air rush, the engine roar, the three engine starts and the catch fall where the
// picture has them, and a camera cut changes the loudness as it does in the page.
import * as film from './film.js';
const FPS = 30, RATE = 48000;
export const state = { recording: false, done: 0, total: 0, error: null, peak: null, seconds: null, file: null };

function wav(samples) {
  const n = samples.length, buf = new ArrayBuffer(44 + 2 * n), v = new DataView(buf);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); tag(8, 'WAVE'); tag(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true); v.setUint32(28, 2 * RATE, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + 2 * i, Math.round(x * 32767), true); }
  return new Blob([buf], { type: 'audio/wav' });
}

// What the sound follows at one moment: the pose, and the camera that sees it.
function moment(t, pose, c) {
  const th = pose.throttle;
  return {
    t, camera: { position: { x: c.x, y: c.y, z: c.z } },
    pose: { pos: { x: pose.pos.x, y: pose.pos.y, z: pose.pos.z }, speed: pose.speed, vent: pose.vent,
            throttle: typeof th === 'number' ? th : Array.from(th) },
  };
}

export async function recordFilm(o = {}) {
  const api = window.__cine, n = film.frames(api), frames = [];
  Object.assign(state, { recording: true, done: 0, total: n, error: null, peak: null, seconds: null, file: null });
  try {
    api.pause();
    for (let i = 0; i < n; i++) {
      const f = film.at(api, i), ch = api.chapters[f.ch], pose = ch.choreo.newPose();
      ch.choreo.sample(f.t, pose);
      ch.cams.update(f.tail ? 'photo' : 'auto', f.t, 16 / 9);         // places the camera without drawing the frame
      const m = moment(f.t, pose, ch.cams.camera.position), last = frames[i - 1];
      frames.push(Object.assign(m, { ch: f.ch, T: ch.T, playing: f.playing, prevT: last && last.ch === f.ch ? last.t : f.t }));
      state.done++;
    }
    await render(api, frames, n / FPS, o.name || 'film_audio');
  } catch (e) { state.error = String(e && e.message || e); }
  state.recording = false;
  return state;
}

export async function record(o = {}) {
  const api = window.__cine;
  const from = o.from || 0, to = o.to === undefined ? 40 : o.to, tail = o.tail === undefined ? 1.0 : o.tail, name = o.name || 'cine_audio';
  const n = Math.round((to - from) * FPS);
  Object.assign(state, { recording: true, done: 0, total: n + 1, error: null, peak: null, seconds: null, file: null });
  try {
    // 1. what the sound follows, frame by frame: the pose, and the camera of the cut that was recorded
    api.pause(); api.setFrame(false); api.setGhosts('off'); api.setCam(o.cam || 'auto'); api.layout();
    const pose = api.choreo.newPose(), frames = [];
    for (let i = 0; i <= n; i++) {
      const t = from + i / FPS;
      api.seek(t); api.renderNow();                       // drawing the frame is what places the camera
      api.choreo.sample(t, pose);
      // the last one stops playback, which leaves the wind for the tail
      frames.push(Object.assign(moment(t, pose, api.cams.camera.position), { playing: i < n, prevT: i ? frames[i - 1].t : t }));
      state.done++;
    }
    await render(api, frames, to - from + tail, name);
  } catch (e) { state.error = String(e && e.message || e); }
  state.recording = false;
  return state;
}

async function render(api, frames, seconds, name) {
  // 2. the film's audio graph, built on an offline context that reports itself as running
  const src = await (await fetch('/src/70_audio.js', { cache: 'no-store' })).text();
  const createAudio = new Function(src + '\nreturn createAudio;')();
  const off = new OfflineAudioContext(1, Math.ceil(seconds * RATE), RATE);
  const idle = () => Promise.resolve();
  const shim = new Proxy(off, {
    get(target, key) {
      if (key === 'state') return 'running';
      if (key === 'resume' || key === 'suspend' || key === 'close') return idle;
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const LiveContext = window.AudioContext, listen = document.addEventListener;
  let audio = null, ok = false;
  try {
    window.AudioContext = function () { return shim; };
    // the page being hidden or shown must not fade the recording
    document.addEventListener = function (type) { if (type !== 'visibilitychange') return listen.apply(this, arguments); };
    audio = createAudio({ C: api.ctx.C, rng: api.ctx.rng, quality: api.ctx.quality, cache: {} });
    ok = audio.enable();
  } finally {
    window.AudioContext = LiveContext; document.addEventListener = listen;
  }
  if (!ok) throw new Error('the sound graph could not be built');

  // 3. every frame's state at its own time
  const step = (f) => { if (f.T) audio.setTimeline(f.T); audio.update({ t: f.t, prevT: f.prevT, dt: f.t - f.prevT, playing: f.playing, camera: f.camera, pose: f.pose }); };
  frames.forEach((f, i) => { if (i === 0) step(f); else off.suspend(i / FPS).then(() => { step(f); off.resume(); }); });
  const data = (await off.startRendering()).getChannelData(0);
  let peak = 0;
  for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
  state.peak = peak; state.seconds = data.length / RATE;

  // 4. hand it to the server
  const url = await new Promise((done, fail) => {
    const r = new FileReader(); r.onload = () => done(r.result); r.onerror = () => fail(r.error); r.readAsDataURL(wav(data));
  });
  const res = await fetch('/__shot?name=' + name, { method: 'POST', body: url });
  if (!res.ok) throw new Error('saving the sound: ' + res.status + ' ' + await res.text());
  state.file = await res.text();
}
