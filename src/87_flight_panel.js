// ─────────────────────────────────────────────────────────────────────────────
// 87_flight_panel.js — the instrument panel for chapters 1, 2 and 4.
//
//   createFlightPanel(root, onSeek) -> { show(chapter), paint(pose) }
// A chapter supplies panel: { steps: [[time, name, why]], rows: [[label, pose => text]], note }.
// ─────────────────────────────────────────────────────────────────────────────
function createFlightPanel(root, onSeek) {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  let items = [], rows = [], now = -1, state = null, chapter = null;
  const section = (title) => { const s = el('section'), h = el('h3', '', title + ' '), st = el('span'); h.appendChild(st); s.appendChild(h); root.appendChild(s); return [s, st]; };
  function show(ch) {
    if (chapter === ch) return;
    chapter = ch; now = -1; root.textContent = '';
    const [seq, st] = section('비행 순서'), list = el('ol', 'seq');
    state = st; seq.appendChild(list);
    items = ch.panel.steps.map(([at, name, why]) => {
      const li = el('li'), b = el('button'); b.type = 'button';
      b.append(el('time', '', at.toFixed(1) + 's'), el('b', '', name), el('small', '', missionClock(ch.clock(at)) + ' · ' + why));
      b.addEventListener('click', () => onSeek(at + 0.02));
      li.appendChild(b); list.appendChild(li); return li;
    });
    const [st2] = section('지금 값');
    rows = ch.panel.rows.map(([label, read]) => { const d = el('div', 'kv'), b = el('b', '', '–'); d.append(el('span', '', label), b); st2.appendChild(d); return [b, read]; });
    root.appendChild(el('p', 'note', ch.panel.note));
  }
  function paint(p) {
    if (!chapter) return;
    let k = 0; chapter.panel.steps.forEach((s, i) => { if (p.t >= s[0]) k = i; });
    if (k !== now) { now = k; state.textContent = chapter.panel.steps[k][1]; items.forEach((li, i) => { li.classList.toggle('is-now', i === k); li.classList.toggle('is-done', i < k); }); }
    for (const [b, read] of rows) { const v = read(p); if (b.textContent !== v) b.textContent = v; }
  }
  return { show, paint };
}
