// Tiny static file server for local preview. Usage: node tools/serve.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const port = Number(process.argv[2] || process.env.PORT || 5173);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

// Development aid: POST /__shot?name=foo with a data: URL body saves the image (or WAV sound) to SHOT_DIR.
const shotDir = process.env.SHOT_DIR || path.join(require('os').tmpdir(), 'cine-shots');

http.createServer((req, res) => {
  if (req.method === 'POST' && (req.url || '').startsWith('/__shot')) {
    const name = ((req.url.split('name=')[1] || 'shot').replace(/[^a-zA-Z0-9_-]/g, '')) || 'shot';
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        const m = /^data:(image\/png|image\/jpeg|audio\/wav);base64,(.+)$/.exec(body);     // audio: video/record_audio.js
        if (!m) throw new Error('not an image or WAV data URL');
        fs.mkdirSync(shotDir, { recursive: true });
        const file = path.join(shotDir, name + { 'image/png': '.png', 'image/jpeg': '.jpg', 'audio/wav': '.wav' }[m[1]]);
        fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
        res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(file);
      } catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end(String(e.message)); }
    });
    return;
  }
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} at http://localhost:${port}/`));
