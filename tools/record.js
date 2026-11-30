// Records the frames of the video with a windowless Chrome, driven over the DevTools protocol (no extra packages).
//   node tools/record.js part1     -> /video/process.html, frames p1_00000.jpg ...
//   node tools/record.js part2     -> /index.html (the cinematic) through video/record_cine.js, frames p2_00000.jpg ...
// The local server must be running (node tools/serve.js 5174); it stores the posted frames in SHOT_DIR
// (default: <temp>/cine-shots). Needs Node 22+ for the built-in WebSocket.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const part = process.argv[2] || 'part1';
const BASE = process.env.CINE_URL || 'http://localhost:5174';
const PORT = Number(process.env.CDP_PORT || 9333);
const CHROME = process.env.CHROME || [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));

const JOBS = {
  part1: {
    url: BASE + '/video/process.html',
    ready: 'window.__proc ? (__proc.state.error || __proc.state.ready) : false',
    start: 'window.__job = __proc.record(); true',
    state: 'JSON.stringify(__proc.state)',
  },
  part2: {
    url: BASE + '/index.html',
    ready: '!!window.__cine && !document.getElementById("stage").classList.contains("is-loading")',
    start: 'import("/video/record_cine.js").then((m) => { window.__rc = m; window.__job = m.record(); }); true',
    state: 'JSON.stringify(window.__rc ? __rc.state : { recording: true, done: 0, total: 0, error: null })',
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const job = JOBS[part];
  if (!job) throw new Error('unknown part: ' + part);
  if (!CHROME) throw new Error('no Chrome or Edge found; set CHROME to the executable');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cine-rec-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--window-size=1920,1080',
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--hide-scrollbars',
    '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank',
  ], { stdio: 'ignore' });
  const stop = () => {
    // On Windows kill() leaves Chrome's child processes behind, and they keep the debugging port.
    try {
      if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
      else chrome.kill();
    } catch (_) {}
    setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {} }, 800);
  };
  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(250);
      try { const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json(); target = list.find((t) => t.type === 'page'); } catch (_) {}
    }
    if (!target) throw new Error('Chrome did not open its debugging port');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('websocket failed')); });
    let seq = 0; const waiting = new Map(); const errors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + ((m.params.exceptionDetails.exception || {}).description || ''));
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
    };
    const send = (method, params) => new Promise((ok) => { const id = ++seq; waiting.set(id, ok); ws.send(JSON.stringify({ id, method, params: params || {} })); });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) throw new Error('page: ' + (r.result.exceptionDetails.exception || {}).description);
      return r.result.result.value;
    };
    await send('Runtime.enable'); await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: job.url });
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) { await sleep(500); try { ready = await evaluate(job.ready); } catch (_) {} }
    if (ready !== true) throw new Error('page not ready: ' + ready + ' ' + errors.join(' | '));
    console.log(part, 'ready;', await evaluate('(() => { const c = document.createElement("canvas"); const g = c.getContext("webgl2") || c.getContext("webgl"); const e = g && g.getExtension("WEBGL_debug_renderer_info"); return g ? (e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "webgl") : "no webgl"; })()'));
    await evaluate(job.start);
    const t0 = Date.now(); let last = -1;
    for (;;) {
      await sleep(4000);
      const s = JSON.parse(await evaluate(job.state));
      if (s.done !== last) { last = s.done; console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s  ${s.done} / ${s.total}` + (s.size ? '  canvas ' + s.size.join('x') : '')); }
      if (s.error) throw new Error('recording failed: ' + s.error);
      if (!s.recording && s.total > 0 && s.done >= s.total) break;
      if (Date.now() - t0 > 40 * 60 * 1000) throw new Error('timed out');
    }
    if (errors.length) console.log('page errors:', errors.slice(0, 5).join(' | '));
    console.log('done in', ((Date.now() - t0) / 1000).toFixed(0), 's');
    ws.close();
  } finally { stop(); }
}

main().then(() => setTimeout(() => process.exit(0), 1200), (e) => { console.error(String(e && e.message || e)); setTimeout(() => process.exit(1), 1200); });
