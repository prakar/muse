import { h } from '../dom.mjs';
import { Button } from '../components/button.mjs';
import { build } from '../router.mjs';

// The update board: the first thing Admin shows. It reports what the daily update last decided, lists what needs your OK, and keeps two overrides: Run now and Pause.
// Everything else on the page is in the tiles under it. The server holds every rule (the ceiling, the bulk guard, the quiet period); this file only draws and asks.
const HEADLINE = { current: 'Muse is up to date.', waiting: 'Notes are waiting; the update starts when they stop changing.', 'needs-you': 'Some notes need your OK before anything is paid for.', paused: 'Updates are paused.', blocked: 'The last update could not run.', busy: 'Update running\u2026' };
const when = iso => iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

// The steps of the job that is running, as waypoints: done, current, still to come. One list per job (the free refresh, then each paid step), then the finish.
const waypoints = jobs => h('div', { class: 'board__way', role: 'group', 'aria-label': 'Progress' }, jobs.map(j => h('ol', { class: 'way', 'aria-label': j.title }, [...j.steps.map((label, i) => h('li', { class: 'way__step ' + (i < j.step ? 'way__step--done' : i === j.step ? 'way__step--now' : ''), 'aria-current': i === j.step ? 'step' : null, text: (i < j.step ? '\u2713 ' : i === j.step ? '\u25CF ' : '') + label })), h('li', { class: 'way__step', text: 'Ready' })])));
// The notes lined up for the next paid run: each title opens the note beside the page; under it, in italics, the first lines of the note, so the queue is recognisable days later.
const lineup = w => h('div', { class: 'board__queue' }, h('h3', { text: `Lined up (${w.total})` }), h('ul', { class: 'board__list' }, w.items.map(n => h('li', {},
  h('a', { href: build('admin', {}, { note: n.id }), text: n.title }), h('small', { class: 'hint', text: `  ${n.kind === 'edited' ? 'edited' : 'new'}${n.changedAt ? ', saved ' + when(n.changedAt) : ''}` }),
  n.snippet ? h('p', { class: 'board__snip' }, h('em', { text: n.snippet })) : null))), w.total > w.items.length ? h('p', { class: 'hint', text: `and ${w.total - w.items.length} more` }) : null);
export async function updateBoard({ api, onChange = () => {} }) {
  const box = h('section', { class: 'board', 'aria-label': 'Update' }), msg = h('p', { class: 'hint board__msg', role: 'status', 'aria-live': 'polite' });
  let timer = null;
  const say = t => { msg.textContent = t; };
  const act = async (fn, after) => { say(''); try { await fn(); if (after) say(after); } catch (e) { say(e.message); } await draw(); onChange(); window.dispatchEvent(new CustomEvent('muse:needs')); };
  async function draw() {
    let v; try { v = await api.adminUpdate(); } catch (e) { box.replaceChildren(h('h2', { class: 'admin__h', text: 'Update' }), h('p', { class: 'empty empty--error', text: 'The update status is not available: ' + e.message })); return; }
    const st = v.state, key = v.paused ? 'paused' : v.busy ? 'busy' : st ? st.state : null, cls = key === 'needs-you' || key === 'blocked' ? 'fresh fresh--stale' : 'fresh fresh--ok';
    const pause = Button({ label: v.paused ? 'Resume updates' : 'Pause updates', size: 'sm', onClick: () => act(() => api.adminUpdatePause(!v.paused)) });
    const run = Button({ label: 'Run now', size: 'sm', variant: 'primary', disabled: v.busy || v.paused || v.role.role !== 'staging' ? '' : null, onClick: () => act(() => api.adminUpdateRun(true), 'Started. This page refreshes while it runs.') });
    box.replaceChildren(...[h('h2', { class: 'admin__h', text: 'Update' }),
      h('p', { class: cls, role: 'status', text: (key ? HEADLINE[key] || key : 'No update has run yet.') + (st && st.at ? '  Checked ' + when(st.at) + '.' : '') }),
      st && st.reasons && st.reasons.length ? h('ul', { class: 'board__why' }, st.reasons.map(r => h('li', { text: r }))) : null,
      v.waiting && v.waiting.items.length ? lineup(v.waiting) : null,
      v.busy && v.progress && v.progress.length ? waypoints(v.progress) : null,
      h('div', { class: 'toolbar' }, run, pause), h('p', { class: 'hint', text: v.role.role !== 'staging' ? 'Run now works on the staging machine, where the vault arrives by fetch. This is the development machine.' : 'Run now sees only notes that have reached this machine: commit and sync them in Obsidian first. A daily update runs by itself; this button skips the quiet period.' }),
      v.open.length ? h('div', { class: 'board__needs' }, h('h3', { text: 'Needs you' }), h('ul', { class: 'board__list' }, v.open.map(a => h('li', {},
        h('span', { text: `${a.newReady + a.editedReady} note${a.newReady + a.editedReady === 1 ? '' : 's'}, about $${Number(a.estimateUsd || 0).toFixed(2)}. ${(a.reasons || []).join(' ')} Expires ${when(a.expires)}.` }),
        h('span', { class: 'toolbar' }, Button({ label: 'Approve', size: 'sm', variant: 'primary', onClick: () => act(() => api.adminApproval(a.id, 'approve'), 'Approved. It runs now.') }), Button({ label: 'Decline', size: 'sm', onClick: () => act(() => api.adminApproval(a.id, 'decline'), 'Declined. It is not raised again for these notes.') })))))) : null,
      h('p', { class: 'hint', text: `This machine: ${v.role.role} (${v.role.source}). Extraction by ${v.settings.provider}. Daily ceiling $${v.settings.dailyCeilingUsd.toFixed(2)}, larger than ${v.settings.bulkLimit} notes asks first.` }), msg].filter(Boolean));   // a null child would show as the text "null"
    clearTimeout(timer); if (v.busy) timer = setTimeout(() => { draw().then(onChange); }, 3000);
  }
  await draw();
  return box;
}
