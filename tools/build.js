// Joins src/NN_*.js into the inline module of src/shell.html.
//
//   node tools/build.js
//
// Writes two files:
//   index.html          a complete, standalone document (open it through a local server or directly)
//   dist/artifact.html  the same page as a fragment (no doctype/html/head/body), for publishing
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const files = fs.readdirSync(srcDir).filter((f) => /^\d\d_.*\.js$/.test(f)).sort();

let js = files
  .map((f) => `\n// ───── ${f} ─────\n` + fs.readFileSync(path.join(srcDir, f), 'utf8'))
  .join('\n');

// Syntax-check the joined module (this also catches name clashes between files).
const probe = path.join(os.tmpdir(), `cine-check-${process.pid}.mjs`);
fs.writeFileSync(probe, 'let THREE;\n' + js);
try {
  execFileSync(process.execPath, ['--check', probe], { stdio: 'pipe' });
} catch (e) {
  const esc = probe.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const msg = String(e.stderr || e.message).replace(new RegExp(esc, 'g'), 'joined.mjs');
  console.error('SYNTAX ERROR in the joined module (its line numbers are 1 more than the joined source):\n' + msg);
  process.exitCode = 1;
} finally {
  try { fs.unlinkSync(probe); } catch (_) {}
}

// An inline script must never contain a literal closing script tag.
js = js.replace(/<\/script/gi, '<\\/script');

const shell = fs.readFileSync(path.join(srcDir, 'shell.html'), 'utf8');
const MODULES = '/*__MODULES__*/', SPLIT = '<!--__BODY__-->';
if (!shell.includes(MODULES)) throw new Error('shell.html is missing the ' + MODULES + ' marker');
if (!shell.includes(SPLIT)) throw new Error('shell.html is missing the ' + SPLIT + ' marker');
const page = shell.replace(MODULES, () => js);
const [head, body] = page.split(SPLIT);

// The fragment: what a host that supplies its own document skeleton expects.
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const fragment = head.trimEnd() + '\n' + body.trimStart();
fs.writeFileSync(path.join(root, 'dist', 'artifact.html'), fragment);

// The standalone document, with the same minimal reset such a host applies.
const standalone = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
  :root { color-scheme: light; box-sizing: border-box; padding: env(safe-area-inset-top, 0px) 0 env(safe-area-inset-bottom, 0px); }
  body { margin: 0; font: 14px system-ui, sans-serif; }
  img { max-width: 100%; }
  [hidden] { display: none !important; }
</style>
${head.trim()}
</head>
<body>
${body.trim()}
</body>
</html>
`;
fs.writeFileSync(path.join(root, 'index.html'), standalone);

const kb = (s) => (Buffer.byteLength(s) / 1024).toFixed(1) + ' kB';
console.log(`built index.html (${kb(standalone)}) and dist/artifact.html (${kb(fragment)}) from ${files.length} modules`);
console.log(files.join('  '));
