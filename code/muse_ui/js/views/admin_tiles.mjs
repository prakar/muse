import { h } from '../dom.mjs';
import { Button } from '../components/button.mjs';
import { planTiles, suggestedMode } from './admin_tasks.mjs';

// The Admin tiles (cartouches): one small tile per concern, always on the page under the update board. A tile shows a label, one bold value and a coloured left edge (the word is
// always there; the colour is a second cue). Tapping it opens a sheet with the details and the actions. The sheet is the platform's own <dialog>: Esc and the Close
// button close it, so does a tap on the dimmed page, and focus is trapped and handed back for us. Which task lives in which tile is the server's (the catalogue's
// `tiles`); this file only draws. A tile marked `page` is a panel the page supplies (Reports, Profile); the others draw their task cards.
const n = x => Number(x || 0).toLocaleString('en-US');
const when = iso => iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

// What a tile says at a glance. `s` is the status the page last read, `tagsWaiting()` the number of new tags waiting for a decision (null while unknown).
export function tileInfo(t, { s, cat, meta, tagsWaiting }) {
  const c = s.counts, d = s.database, m = s.money;
  if (t.id === 'safe') { const b = d.backups[0], left = (s.leftovers || []).length; return { value: b ? 'backed up ' + when(b.at) : 'no backup yet', note: left ? n(left) + ' leftover' + (left === 1 ? '' : 's') + ' to tidy' : '', tone: b ? 'ok' : 'warn' }; }
  if (t.id === 'tags') { const w = tagsWaiting(); return { value: w == null ? 'review' : w ? n(w) + ' to review' : 'none waiting', note: '', tone: w ? 'warn' : 'ok' }; }
  if (t.id === 'profile') { const a = (((meta || {}).pack || {}).catalogue || []).find(r => r.active); return { value: a ? a.label : 'default', note: '', tone: 'dim' }; }
  if (t.id === 'steps') return { value: c.pending ? n(c.pending) + ' waiting' : 'nothing waiting', note: '', tone: 'info' };
  if (t.id === 'reports') return { value: n(c.notes) + ' notes', note: '$' + Number(m.spent).toFixed(2) + ' spent', tone: 'info' };
  if (t.id === 'dev') return { value: (t.tasks.length + 1) + ' checks', note: '', tone: 'dim' };
  if (t.id === 'setup') return { value: 'new install', note: '', tone: 'warn' };
  return { value: n(t.tasks.length) + ' task' + (t.tasks.length === 1 ? '' : 's'), note: '', tone: 'dim' };
}

// Returns { node, update(status) }. tasks: what tasksSection returned. panels: { reports, profile } nodes. before: { [tileId]: node } placed above a tile's cards (the drift check).
export function tileGrid({ cat, status, meta = null, tasks, panels = {}, before = {}, tagsWaiting = () => null }) {
  let s = status;
  const tiles = planTiles(cat, { empty: suggestedMode(cat) === 'setup' }).filter(t => !t.page || panels[t.page]);   // a page tile whose panel this server cannot supply (no profile catalogue on an old one) is left out
  const grid = h('div', { class: 'cartouches', role: 'group', 'aria-label': 'Maintenance tiles' }), dlg = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' });
  const show = () => { if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', ''); };
  const close = () => { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); };
  dlg.addEventListener('click', e => { if (e.target === dlg) close(); });   // only the dimmed page counts: the sheet's own padding is inside .sheet__in
  const open = t => {
    const i = tileInfo(t, { s, cat, meta, tagsWaiting }), body = t.page ? panels[t.page] || h('p', { class: 'empty', text: 'This is not available on this server.' }) : h('div', {}, before[t.id] || null, tasks.bodyFor(t));
    dlg.replaceChildren(h('div', { class: 'sheet__in' },
      h('header', { class: 'sheet__head' }, h('h2', { id: 'sheet-title', text: t.title }), h('span', { class: 'sheet__pill', text: i.value }), Button({ label: 'Close', size: 'sm', onClick: close })),
      h('p', { class: 'hint', text: t.hint }), h('div', { class: 'sheet__body' }, body), t.page || !tasks.output ? null : h('div', { class: 'sheet__out' }, tasks.output)));
    show();
  };
  const paint = () => grid.replaceChildren(...tiles.map(t => { const i = tileInfo(t, { s, cat, meta, tagsWaiting });
    return h('button', { type: 'button', class: 'cartouche cartouche--' + i.tone, 'aria-haspopup': 'dialog', onclick: () => open(t) }, h('span', { class: 'cartouche__k', text: t.title }), h('span', { class: 'cartouche__v', text: i.value }), i.note ? h('small', { class: 'cartouche__n', text: i.note }) : null); }));
  paint();
  const node = h('section', { class: 'tilebox', 'aria-label': 'Maintenance' }, h('h2', { class: 'admin__h', text: 'Maintenance' }), h('p', { class: 'hint', text: 'Tap a tile to open its detail. Esc, Close, or a tap outside closes it.' }), grid, dlg);
  return { node, update: x => { s = x; paint(); } };
}
