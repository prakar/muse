import { h } from '../dom.mjs';

// The database-against-code check, as a box that keeps itself current: it asks the server again every ten minutes (read-only), so a database job
// that fixes or breaks something shows up without a page reload. Stops asking once the page has gone. A server that cannot be reached keeps the last
// answer on screen and says how old it is.
const ago = iso => { if (!iso) return ''; const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 1 ? 'just now' : m + ' min ago'; };

// A row of dots: the first is Muse itself, answered by the request that fetches the rest (so it is a real answer from Muse, not a bare port connect). One miss is
// amber ("missed once"), two in a row red, so a restart does not flash red. The others come from the server (the shell's disk, memory and failed-unit checks).
// Colour is never the only cue: every dot carries its word.
const WORD = { ok: 'ok', warn: 'check', bad: 'down', dim: 'unknown' };
// A timer that must not keep a test process alive.
const later = (set, f, ms) => { const t = set(f, ms); if (t && typeof t.unref === 'function') t.unref(); return t; };

export function healthRow({ ping, every = 60000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const node = h('div', { class: 'healthrow', role: 'group', 'aria-label': 'Health' });
  let timer = null, misses = 0, dots = [], at = null;
  const dot = d => h('span', { class: 'hdot hdot--' + d.level, title: d.text || '' }, h('i', { class: 'hdot__d', 'aria-hidden': 'true' }), h('span', { class: 'hdot__l', text: d.name + ' ' + WORD[d.level] }));
  const draw = () => {
    const me = misses === 0 ? { level: 'ok', text: 'Muse answered a moment ago.' } : misses === 1 ? { level: 'warn', text: 'Muse missed one check.' } : { level: 'bad', text: 'Muse has not answered ' + misses + ' checks in a row.' };
    node.replaceChildren(...[{ name: 'Muse', ...me }, ...(misses ? [] : dots)].map(dot));
  };
  const tick = async () => {
    try { const r = await ping(); dots = (r && r.dots) || []; at = r && r.checked; misses = 0; } catch (e) { misses += 1; }
    draw(); timer = later(setTimer, tick, every);
  };
  draw(); timer = later(setTimer, tick, 0);   // the first answer fills in the other dots at once, not a minute later
  return { node, tick, stop: () => clearTimer(timer) };
}

export function integrityBox({ first, ping, every = 600000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const node = h('div', { class: 'integrity-box' });
  let timer = null, last = first, failed = false;
  const draw = () => {
    const r = last, fixed = r.degraded && r.level !== 'fatal', bad = r.degraded || r.level === 'fatal', notes = r.findings || [];
    const age = 'Checked ' + ago(r.checkedAt) + (failed ? '; the last re-check could not reach Muse' : '') + '.';
    node.replaceChildren(...[
      bad ? h('div', { class: 'fresh fresh--stale integrity', role: 'alert' }, h('p', { text: fixed ? 'The database now matches this code, but Muse started in repair mode and is still running Admin-only. Run  muse restart  so it reads the database.' : r.degraded ? 'Muse is in repair mode: the database does not match this code, so only Admin is working.' : 'The database does not match this code right now.' }),
        ...notes.map(x => h('p', { text: (x.level === 'fatal' ? 'Problem: ' : 'Note: ') + x.msg + (x.fix ? '  Fix: ' + x.fix : '') })), h('p', { class: 'hint', text: age }))
      : notes.length ? h('p', { class: 'fresh', role: 'status', text: 'Integrity notes: ' + notes.map(x => x.msg).join(' ') + ' ' + age })
      : failed ? h('p', { class: 'hint', text: age }) : null].filter(Boolean));
  };
  const tick = async () => {
    if (node.isConnected === false) return;   // the page has gone: stop asking
    try { const r = await ping(); if (r && r.findings) { last = { ...r, degraded: first.degraded }; failed = false; } else failed = true; } catch (e) { failed = true; }
    draw(); timer = later(setTimer, tick, every);
  };
  draw(); timer = later(setTimer, tick, every);
  return { node, tick, stop: () => clearTimer(timer) };
}
