'use strict';
// `muse update`: one idempotent command that keeps Muse equal to the vault. Free steps always run; paid steps run only inside the standing policy
// (code/lib/update_policy.js); otherwise an approval request is written and the owner decides in Admin.
// State lives in files under <home>/logs/update (state.json, paused, lock, approvals/), never in vault.db, so a restore or a copied-over database cannot erase it.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const Policy = require('./update_policy');

const APPROVAL_HOURS = 168;   // a week: the owner may go slow for days, and a request that sits is not nagged about again until it expires
const dirs = home => { const d = path.join(home, 'logs', 'update'); return { d, state: path.join(d, 'state.json'), paused: path.join(d, 'paused'), lock: path.join(d, 'lock'), appr: path.join(d, 'approvals') }; };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 1)); fs.renameSync(f + '.tmp', f); };
const alive = pid => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const startOfDay = now => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.toISOString(); };

// What is waiting right now. Read-only. `root` is the vault copy folder (edited notes are found by comparing it with the database).
// editedAt(rel_path) -> milliseconds or null: when the note was last changed. On the staging machine the file's own time is only when git fetched it, so the caller
// passes the commit time instead (update_kit.js); without it the file time is used, which is right where Obsidian saves the files.
function gather({ db, root, now = Date.now(), settings, role, paused = false, blockedBy = null, editedAt = null }) {
  const N = require('../nuggetizer'), Bud = require('./budget');
  const fresh = N.pickCandidates(db, N.parseArgs(['--all']), null), edited = N.pickCandidates(db, N.parseArgs(['--edited']), root);
  const mtimes = new Map(db.prepare('SELECT id, file_mtime FROM vault_notes').all().map(r => [r.id, Date.parse(r.file_mtime)]));
  const quiet = r => !(now - ((editedAt && editedAt(r.rel_path)) || mtimes.get(r.id) || 0) < settings.settleMinutes * 60000);
  const ready = rows => rows.filter(r => (r.word_count || 0) >= 3);   // shorter notes cost nothing: they ride along and are not "work"
  const newReady = ready(fresh), editedReady = ready(edited);
  const unsettled = [...newReady, ...editedReady].filter(r => !quiet(r)).length;
  const estimateUsd = N.estimateCost(fresh, settings.provider) + N.estimateCost(edited, settings.provider);
  const sig = crypto.createHash('sha1').update(JSON.stringify([newReady.map(r => r.id).sort((a, b) => a - b), editedReady.map(r => r.id).sort((a, b) => a - b)])).digest('hex').slice(0, 12);
  return { paused, blockedBy, role: role.role, newReady: newReady.length, editedReady: editedReady.length, unsettled, estimateUsd, spentTodayUsd: Bud.spentSince(db, startOfDay(now)), signature: sig };
}

// ---- approvals: one small file per request -------------------------------------------------------------------------------------------------------------------
function approvals(home, now = () => Date.now()) {
  const A = dirs(home).appr, file = id => path.join(A, id + '.json'), validId = id => /^[\w-]{6,60}$/.test(String(id || ''));
  const all = () => { try { return fs.readdirSync(A).filter(f => f.endsWith('.json')).map(f => readJson(path.join(A, f))).filter(Boolean).sort((a, b) => b.created.localeCompare(a.created)); } catch (e) { return []; } };
  const expire = a => { if (a && a.status === 'open' && Date.parse(a.expires) < now()) { a.status = 'expired'; a.decided = new Date(now()).toISOString(); writeJson(file(a.id), a); } return a; };
  const list = () => all().map(expire);
  const get = id => (validId(id) ? expire(readJson(file(id))) : null);
  // Raise a request for these facts, unless one is already open or was already decided for the very same notes.
  function raise(facts, reasons) {
    const same = list().find(a => a.signature === facts.signature && ['open', 'declined'].includes(a.status));
    if (same) return { approval: same, created: false };
    list().filter(a => a.status === 'open').forEach(a => { a.status = 'superseded'; a.decided = new Date(now()).toISOString(); writeJson(file(a.id), a); });
    const at = new Date(now()), id = at.toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex');
    const a = { id, status: 'open', created: at.toISOString(), expires: new Date(now() + APPROVAL_HOURS * 3600000).toISOString(), newReady: facts.newReady, editedReady: facts.editedReady,
      estimateUsd: facts.estimateUsd, spentTodayUsd: facts.spentTodayUsd, signature: facts.signature, reasons };
    writeJson(file(id), a); return { approval: a, created: true };
  }
  function decide(id, decision, by = 'owner') {
    const a = get(id); if (!a) throw new Error('No such request.');
    if (a.status !== 'open') throw new Error(`That request is ${a.status}, not open.`);
    if (!['approve', 'decline'].includes(decision)) throw new Error('The decision must be approve or decline.');
    a.status = decision === 'approve' ? 'approved' : 'declined'; a.decided = new Date(now()).toISOString(); a.by = by; writeJson(file(id), a); return a;
  }
  const close = (id, status, note) => { const a = readJson(file(id)); if (a) { a.status = status; a.note = note; a.decided = new Date(now()).toISOString(); writeJson(file(id), a); } return a; };
  return { list, get, raise, decide, close };
}

// ---- the run -------------------------------------------------------------------------------------------------------------------------------------------------
// deps: jobs (start/get), openDb() -> read-only database, root (vault copy), home, role ({role,source}), settings, now, poll(ms)
async function runUpdate(deps) {
  const { jobs, openDb, root, home, role, editedAt = null, now = () => Date.now(), poll = ms => new Promise(r => setTimeout(r, ms)) } = deps, D = dirs(home), log = deps.log || (() => {});
  // A manual run (the owner pressed the button, or --now) skips the quiet period: they have decided the notes are done. The timer's run keeps it.
  const settings = deps.manual ? { ...deps.settings, settleMinutes: 0 } : deps.settings;
  const wait = async id => { for (;;) { const j = jobs.get(id); if (j && j.state !== 'running') return j; await poll(400); } };
  const snapshot = (blockedBy, extra = {}) => { const db = openDb(); try { return gather({ db, root, now: now(), settings, role, editedAt, paused: fs.existsSync(D.paused), blockedBy, ...extra }); } finally { db.close(); } };
  const save = (state, facts, more = {}) => { const o = { at: new Date(now()).toISOString(), state: state.state, action: state.action, reasons: state.reasons, facts, role: role.role, ...more }; writeJson(D.state, o); return o; };

  if (fs.existsSync(D.paused)) { const f = snapshot(null); return save(Policy.decide(f, settings), f); }
  fs.mkdirSync(D.d, { recursive: true });
  const held = readJson(D.lock); if (held && alive(held.pid) && now() - Date.parse(held.at) < 6 * 3600000) return Object.assign({ state: 'busy', reasons: ['Another update is running (pid ' + held.pid + ').'] }, {});
  writeJson(D.lock, { pid: process.pid, at: new Date(now()).toISOString() });
  try {
    log('Free chain: fetch, copy, index, count.');
    const free = await wait(jobs.start('refresh', {}, { go: true }).id);
    if (free.state !== 'done') { const f = snapshot(`The free chain stopped: "${free.title}" ${free.state} at step ${free.step + 1} (job ${free.id}).`); return save(Policy.decide(f, settings), f, { job: free.id }); }
    let facts = snapshot(null), d = Policy.decide(facts, settings), ran = [];
    if (d.action === 'run-paid') ran = await paid({ jobs, wait, facts, settings, log });
    else if (d.action === 'ask') {
      const r = approvals(home, now).raise(facts, d.reasons);
      return save(d, facts, { approval: r.approval.id, job: free.id });
    }
    if (ran.length) { facts = snapshot(ran.failed ? `A paid step stopped: ${ran.failed}` : null); d = Policy.decide(facts, settings); }
    return save(d, facts, { job: free.id, paidJobs: ran.map(j => j.id) });
  } finally { try { fs.unlinkSync(D.lock); } catch (e) { /* gone */ } }
}

// The paid chain: new notes (which includes the free tail), then edited notes (which ends with the free tail too). Each step's count gate is satisfied by the facts just gathered.
async function paid({ jobs, wait, facts, settings, log }) {
  const ran = [];
  const steps = [['refresh-process', facts.newReady], ['reprocess-edited', facts.editedReady]].filter(s => s[1] > 0);
  for (const [task, n] of steps) {
    log(`Paid step ${task}: ${n} note(s).`);
    const j = await wait(jobs.start(task, { provider: settings.provider }, { go: true, expect: n }).id); ran.push(j);
    if (j.state !== 'done') { ran.failed = `"${j.title}" ${j.state} (job ${j.id})`; break; }
  }
  return ran;
}

// Approving runs the paid chain for exactly the notes the request named. If the notes have changed since, the request is closed as stale and a new one is raised by the next update.
async function approve(deps, id, by = 'owner') {
  const { jobs, openDb, root, home, role, settings, editedAt = null, now = () => Date.now(), poll = ms => new Promise(r => setTimeout(r, ms)) } = deps, store = approvals(home, now);
  const a = store.get(id); if (!a) throw new Error('No such request.'); if (a.status !== 'open') throw new Error(`That request is ${a.status}, not open.`);
  const db = openDb(); let facts; try { facts = gather({ db, root, now: now(), settings, role, editedAt }); } finally { db.close(); }
  if (facts.signature !== a.signature) { store.close(id, 'superseded', 'The waiting notes changed after this request was made.'); throw new Error('The waiting notes have changed since this request. It is closed; the next update raises a fresh one.'); }
  store.decide(id, 'approve', by);
  const wait = async jid => { for (;;) { const j = jobs.get(jid); if (j && j.state !== 'running') return j; await poll(400); } };
  const ran = await paid({ jobs, wait, facts, settings, log: deps.log || (() => {}) });
  return { approval: store.get(id), jobs: ran.map(j => ({ id: j.id, task: j.task, state: j.state })), failed: ran.failed || null };
}

// The notes lined up for the next paid run, for the Admin page: title, a couple of lines to jog the memory, and when each was last changed.
// A note under 3 words rides along free and is not listed (it is not work). `limit` caps the list; `total` is the full count.
function snippet(root, relPath) {
  try {
    const f = require('./note_path').locate(relPath, root, fs); if (!f) return '';
    let t = fs.readFileSync(f, 'utf8').slice(0, 6000).replace(/\r/g, ''); t = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
    const lines = t.split('\n').map(l => l.replace(/^#+\s*/, '').replace(/^\s*[-*>]\s+/, '').trim()).filter(Boolean);
    return lines.slice(0, 2).join(' / ').slice(0, 220);
  } catch (e) { return ''; }
}
function waiting({ db, root, editedAt = null, limit = 50 }) {
  const N = require('../nuggetizer'), mt = new Map(db.prepare('SELECT id, file_mtime FROM vault_notes').all().map(r => [r.id, Date.parse(r.file_mtime)]));
  const rows = [...N.pickCandidates(db, N.parseArgs(['--all']), null).map(r => ({ r, kind: 'new' })), ...N.pickCandidates(db, N.parseArgs(['--edited']), root).map(r => ({ r, kind: 'edited' }))].filter(x => (x.r.word_count || 0) >= 3);
  const items = rows.map(({ r, kind }) => ({ id: r.id, title: r.title || r.rel_path, relPath: r.rel_path, words: r.word_count, kind, changedAt: ((editedAt && editedAt(r.rel_path)) || mt.get(r.id) || 0) }))
    .sort((a, b) => b.changedAt - a.changedAt).map(x => ({ ...x, changedAt: x.changedAt ? new Date(x.changedAt).toISOString() : null }));
  return { total: items.length, items: items.slice(0, limit).map(x => ({ ...x, snippet: snippet(root, x.relPath) })) };
}
const pause = (home, on) => { const D = dirs(home); fs.mkdirSync(D.d, { recursive: true }); if (on) fs.writeFileSync(D.paused, new Date().toISOString() + '\n'); else try { fs.unlinkSync(D.paused); } catch (e) { /* not paused */ } };
const readState = home => readJson(dirs(home).state);
const isPaused = home => fs.existsSync(dirs(home).paused);

module.exports = { gather, waiting, snippet, approvals, runUpdate, approve, pause, isPaused, readState, dirs, APPROVAL_HOURS };
