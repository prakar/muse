'use strict';
// `muse update`: the standing policy, the approval requests, and the orchestration. No network and no model: jobs are fakes that change the in-memory database the way the real ones do.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const B = require('../code/lib/burrs'), P = require('../code/lib/update_policy'), U = require('../code/lib/muse_update'), Bud = require('../code/lib/budget');

const NOW = Date.parse('2026-12-27T12:00:00.000Z'), QUIET = '2026-12-27T08:00:00.000Z', JUST = new Date(NOW - 2 * 60000).toISOString();
const staging = { role: 'staging', source: 'test' }, dev = { role: 'dev', source: 'test' };
const S = P.settings({ env: {}, config: {} });

function world(notes = [[1, 'A', 40, QUIET], [2, 'B', 60, QUIET], [3, 'C', 80, QUIET]]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-upd-')), root = path.join(home, 'copy'); fs.mkdirSync(root);
  const db = new DatabaseSync(':memory:'); db.exec(B.SCHEMA_SQL);
  db.exec('CREATE TABLE api_budget (id INTEGER PRIMARY KEY, provider TEXT, component TEXT, note_id INTEGER, queue_id INTEGER, tokens_in INTEGER, tokens_out INTEGER, cost_usd REAL, called_at TEXT)');
  db.exec('CREATE TABLE vault_notes (id INTEGER PRIMARY KEY, rel_path TEXT, title TEXT, source_url TEXT, word_count INTEGER, quarry_exclude INTEGER, file_mtime TEXT)');
  const add = db.prepare('INSERT INTO vault_notes (id,rel_path,title,source_url,word_count,quarry_exclude,file_mtime) VALUES (?,?,?,?,?,0,?)');
  notes.forEach(([id, t, wc, m]) => add.run(id, t + '.md', t, null, wc, m));
  const view = () => new Proxy(db, { get: (t, k) => (k === 'close' ? () => {} : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  const spend = (usd, at) => db.prepare("INSERT INTO api_budget (provider,component,cost_usd,called_at) VALUES ('gemini','x',?,?)").run(usd, at);
  const put = (id, t, wc, m) => add.run(id, t + '.md', t, null, wc, m);
  return { home, root, db, openDb: view, put, spend };
}

// Fake jobs: records each start; a paid task marks every waiting note as extracted, the way the real run does. `fail` makes one task stop.
function fakeJobs(w, { fail = null } = {}) {
  const calls = [], done = new Map();
  return {
    calls,
    start(task, params, opts) {
      calls.push({ task, params, opts }); const id = 'job-' + calls.length + '-' + task;
      if (task === 'refresh-process' && fail !== task) w.db.prepare("INSERT INTO nuggetize_status (note_id, prompt_version, status, at) SELECT id, ?, 'ok', '2026-12-27T11:00:00.000Z' FROM vault_notes WHERE id NOT IN (SELECT note_id FROM nuggetize_status)").run(B.PROMPT_VERSION);
      done.set(id, { id, task, title: task, state: fail === task ? 'failed' : 'done', step: 2 }); return { id };
    },
    get: id => done.get(id) || null
  };
}
const deps = (w, jobs, over = {}) => ({ jobs, openDb: w.openDb, root: w.root, home: w.home, role: staging, settings: S, now: () => NOW, poll: async () => {}, ...over });

test('settings: defaults, the environment wins over muse.yaml, and a bad value names where it came from', () => {
  assert.deepStrictEqual(S, { dailyCeilingUsd: 0.25, bulkLimit: 15, settleMinutes: 10, provider: 'gemini' });
  const s = P.settings({ env: { MUSE_UPDATE_BULK: '40' }, config: { update: { bulk_limit: 5, daily_ceiling_usd: 1, settle_minutes: 0 } } });
  assert.strictEqual(s.bulkLimit, 40); assert.strictEqual(s.dailyCeilingUsd, 1); assert.strictEqual(s.settleMinutes, 0);
  assert.throws(() => P.settings({ env: { MUSE_UPDATE_DAILY_USD: 'lots' } }), /MUSE_UPDATE_DAILY_USD.*"lots"/);
  assert.throws(() => P.settings({ config: { update: { bulk_limit: 0 } } }), /muse\.yaml update\.bulk_limit/);
});

test('decide: every rule, in order', () => {
  const f = o => ({ role: 'staging', newReady: 3, editedReady: 0, unsettled: 0, estimateUsd: 0.01, spentTodayUsd: 0, ...o });
  assert.strictEqual(P.decide(f({ paused: true }), S).state, 'paused');
  assert.strictEqual(P.decide(f({ blockedBy: 'boom' }), S).state, 'blocked');
  assert.deepStrictEqual(P.decide(f({ newReady: 0 }), S), { state: 'current', action: 'none', reasons: [] });
  assert.match(P.decide(f({ newReady: 0, unsettled: 1 }), S).reasons[0], /still being edited/);
  assert.deepStrictEqual([P.decide(f({ unsettled: 1 }), S).state, P.decide(f({ unsettled: 1 }), S).action], ['waiting', 'wait']);
  assert.deepStrictEqual(P.decide(f({}), S), { state: 'waiting', action: 'run-paid', reasons: [] }, 'inside the policy on a staging machine: it just runs');
  const dev1 = P.decide(f({ role: 'dev' }), S); assert.strictEqual(dev1.action, 'ask'); assert.match(dev1.reasons[0], /dev machine/);
  assert.match(P.decide(f({ newReady: 16 }), S).reasons[0], /16 notes changed at once \(the limit is 15\)/);
  assert.strictEqual(P.decide(f({ newReady: 10, editedReady: 5 }), S).action, 'run-paid', 'new plus edited at the limit is still inside it');
  assert.match(P.decide(f({ spentTodayUsd: 0.24, estimateUsd: 0.02 }), S).reasons[0], /over the daily ceiling \$0\.25/);
  assert.strictEqual(P.decide(f({ role: 'dev', newReady: 99, spentTodayUsd: 5 }), S).reasons.length, 3, 'all the reasons are given, not just the first');
});

test('gather: counts what is waiting, ignores excluded, stub and quiet-period notes correctly, and prices today only', () => {
  const w = world([[1, 'A', 40, QUIET], [2, 'B', 2, QUIET], [3, 'C', 80, JUST], [4, 'D', 50, QUIET]]);
  w.db.prepare('UPDATE vault_notes SET quarry_exclude=1 WHERE id=4').run();
  w.spend(0.07, new Date(NOW - 1000).toISOString()); w.spend(9, new Date(NOW - 48 * 3600000).toISOString());
  const f = U.gather({ db: w.db, root: w.root, now: NOW, settings: S, role: staging });
  assert.strictEqual(f.newReady, 2, 'A and C; B is a stub (2 words) and D is excluded');
  assert.strictEqual(f.unsettled, 1, 'C was touched two minutes ago');
  assert.strictEqual(f.spentTodayUsd, 0.07, 'the old spend is not today');
  assert.ok(f.estimateUsd > 0 && f.estimateUsd < 0.1);
  const g = U.gather({ db: w.db, root: w.root, now: NOW, settings: S, role: staging });
  assert.strictEqual(g.signature, f.signature, 'the same notes give the same signature');
  w.put(5, 'E', 30, QUIET);
  assert.notStrictEqual(U.gather({ db: w.db, root: w.root, now: NOW, settings: S, role: staging }).signature, f.signature, 'a new note changes it');
});

test('approvals: one open request per set of notes; a declined set is not asked again; a new set supersedes; decisions happen once; they expire', () => {
  const w = world(); let t = NOW; const ap = U.approvals(w.home, () => t);
  const facts = { newReady: 3, editedReady: 0, estimateUsd: 0.02, spentTodayUsd: 0, signature: 'aaa' };
  const r1 = ap.raise(facts, ['why']); assert.ok(r1.created); assert.strictEqual(r1.approval.status, 'open');
  assert.strictEqual(ap.raise(facts, ['why']).created, false, 'the same notes: no second request');
  const r2 = ap.raise({ ...facts, newReady: 4, signature: 'bbb' }, ['why']); assert.ok(r2.created);
  assert.strictEqual(ap.get(r1.approval.id).status, 'superseded', 'the older open request is closed when the notes change');
  assert.strictEqual(ap.decide(r2.approval.id, 'decline').status, 'declined');
  assert.throws(() => ap.decide(r2.approval.id, 'approve'), /declined, not open/);
  assert.strictEqual(ap.raise({ ...facts, newReady: 4, signature: 'bbb' }, []).created, false, 'declined for those very notes: not raised again');
  const r3 = ap.raise({ ...facts, signature: 'ccc' }, []); t += (U.APPROVAL_HOURS + 1) * 3600000;
  assert.strictEqual(ap.get(r3.approval.id).status, 'expired');
  assert.throws(() => ap.decide(r3.approval.id, 'approve'), /expired/);
  assert.strictEqual(ap.get('../../etc/passwd'), null, 'an id is never used as a path');
});

test('update: inside the policy on a staging machine the free chain, then the paid chain, run with the count as the gate, and Muse ends up current', async () => {
  const w = world(), jobs = fakeJobs(w);
  const s = await U.runUpdate(deps(w, jobs));
  assert.deepStrictEqual(jobs.calls.map(c => c.task), ['refresh', 'refresh-process']);
  assert.deepStrictEqual(jobs.calls[0].opts, { go: true }); assert.deepStrictEqual(jobs.calls[1].opts, { go: true, expect: 3 });
  assert.strictEqual(s.state, 'current'); assert.strictEqual(U.readState(w.home).state, 'current');
  assert.strictEqual(fs.existsSync(U.dirs(w.home).lock), false, 'the lock is released');
  const again = await U.runUpdate(deps(w, fakeJobs(w)));
  assert.strictEqual(again.state, 'current', 'running it again does nothing more (idempotent)');
});

test('update: nothing waiting means only the free chain runs, and nothing is asked', async () => {
  const w = world([]), jobs = fakeJobs(w);
  const s = await U.runUpdate(deps(w, jobs));
  assert.deepStrictEqual(jobs.calls.map(c => c.task), ['refresh']); assert.strictEqual(s.state, 'current');
  assert.deepStrictEqual(U.approvals(w.home).list(), []);
});

test('update: a failed free chain is "blocked", names the step, and starts no paid work', async () => {
  const w = world(), jobs = fakeJobs(w, { fail: 'refresh' });
  const s = await U.runUpdate(deps(w, jobs));
  assert.strictEqual(s.state, 'blocked'); assert.match(s.reasons[0], /free chain stopped.*"refresh" failed/);
  assert.deepStrictEqual(jobs.calls.map(c => c.task), ['refresh']);
});

test('update: a failed paid step is "blocked" and the second paid step is not started', async () => {
  const w = world(), jobs = fakeJobs(w, { fail: 'refresh-process' });
  const s = await U.runUpdate(deps(w, jobs));
  assert.strictEqual(s.state, 'blocked'); assert.match(s.reasons[0], /paid step stopped.*refresh-process/);
});

test('update: over the policy it asks once, runs nothing paid, and does not nag on the next tick', async () => {
  const w = world(); w.spend(0.3, new Date(NOW - 1000).toISOString());
  const s = await U.runUpdate(deps(w, fakeJobs(w)));
  assert.strictEqual(s.state, 'needs-you'); assert.match(s.reasons[0], /daily ceiling/); assert.ok(s.approval);
  assert.strictEqual(U.approvals(w.home).list().length, 1);
  const jobs2 = fakeJobs(w); await U.runUpdate(deps(w, jobs2));
  assert.strictEqual(U.approvals(w.home).list().length, 1, 'the same request is not raised again'); assert.deepStrictEqual(jobs2.calls.map(c => c.task), ['refresh']);
});

test('update: a dev machine and a bulk change both ask; recently edited notes make it wait', async () => {
  const w = world(); const s = await U.runUpdate(deps(w, fakeJobs(w), { role: dev }));
  assert.strictEqual(s.state, 'needs-you'); assert.match(s.reasons[0], /dev machine/);
  const many = world(Array.from({ length: 16 }, (_, i) => [i + 1, 'N' + i, 40, QUIET]));
  assert.match((await U.runUpdate(deps(many, fakeJobs(many)))).reasons[0], /16 notes changed at once/);
  const busy = world([[1, 'A', 40, JUST]]), j = fakeJobs(busy), r = await U.runUpdate(deps(busy, j));
  assert.deepStrictEqual([r.state, r.action], ['waiting', 'wait']); assert.deepStrictEqual(j.calls.map(c => c.task), ['refresh']);
});

test('a manual run skips the quiet period; the timer\'s run keeps it', async () => {
  const w = world([[1, 'A', 40, JUST]]), j1 = fakeJobs(w);
  assert.strictEqual((await U.runUpdate(deps(w, j1))).action, 'wait'); assert.deepStrictEqual(j1.calls.map(c => c.task), ['refresh']);
  const j2 = fakeJobs(w), s = await U.runUpdate(deps(w, j2, { manual: true }));
  assert.deepStrictEqual(j2.calls.map(c => c.task), ['refresh', 'refresh-process'], 'the button processes the note edited two minutes ago'); assert.strictEqual(s.state, 'current');
});

test('pause: a paused update starts nothing at all; resume lifts it', async () => {
  const w = world(), jobs = fakeJobs(w); U.pause(w.home, true);
  assert.strictEqual((await U.runUpdate(deps(w, jobs))).state, 'paused'); assert.strictEqual(jobs.calls.length, 0); assert.ok(U.isPaused(w.home));
  U.pause(w.home, false); assert.strictEqual(U.isPaused(w.home), false);
  assert.strictEqual((await U.runUpdate(deps(w, jobs))).state, 'current');
});

test('lock: an update already running (a live process holds the lock) is not doubled', async () => {
  const w = world(), jobs = fakeJobs(w), D = U.dirs(w.home); fs.mkdirSync(D.d, { recursive: true });
  fs.writeFileSync(D.lock, JSON.stringify({ pid: process.pid, at: new Date(NOW - 60000).toISOString() }));
  const s = await U.runUpdate(deps(w, jobs));
  assert.strictEqual(s.state, 'busy'); assert.strictEqual(jobs.calls.length, 0);
  fs.writeFileSync(D.lock, JSON.stringify({ pid: 2147483000, at: new Date(NOW - 60000).toISOString() }));
  assert.strictEqual((await U.runUpdate(deps(w, fakeJobs(w)))).state, 'current', 'a lock whose process is gone does not block');
});

test('approve: runs the paid chain for exactly the notes the request named; changed notes close it as stale; a closed request cannot be used', async () => {
  const w = world(); w.spend(0.3, new Date(NOW - 1000).toISOString());
  const first = await U.runUpdate(deps(w, fakeJobs(w))), id = first.approval, jobs = fakeJobs(w);
  const r = await U.approve(deps(w, jobs), id);
  assert.strictEqual(r.approval.status, 'approved'); assert.deepStrictEqual(jobs.calls.map(c => [c.task, c.opts.expect]), [['refresh-process', 3]]); assert.strictEqual(r.failed, null);
  await assert.rejects(() => U.approve(deps(w, fakeJobs(w)), id), /approved, not open/);

  const v = world(); v.spend(0.3, new Date(NOW - 1000).toISOString());
  const req = (await U.runUpdate(deps(v, fakeJobs(v)))).approval;
  v.put(9, 'Late', 30, QUIET);
  const j2 = fakeJobs(v); await assert.rejects(() => U.approve(deps(v, j2), req), /changed since this request/);
  assert.strictEqual(j2.calls.length, 0, 'nothing ran'); assert.strictEqual(U.approvals(v.home).get(req).status, 'superseded');
});

test('the shared estimate and today-spend helpers exist where the policy expects them', () => {
  const N = require('../code/nuggetizer');
  assert.strictEqual(N.estimateCost([], 'gemini'), 0); assert.ok(N.estimateCost([{ word_count: 100 }], 'gemini') > 0);
  assert.strictEqual(typeof Bud.spentSince, 'function');
});

test('CLI: state, pause, resume and the approvals list work from the command line, with a clear message when there is nothing yet', () => {
  const { spawnSync } = require('node:child_process'), home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-upd-cli-')), OPS = path.join(__dirname, '..', 'code', 'muse_ops.js');
  const run = (...a) => spawnSync(process.execPath, ['--no-warnings', OPS, ...a], { encoding: 'utf8', env: { ...process.env, QUARRY_HOME: home, QUARRY_DB: path.join(home, 'vault.db'), MUSE_ROLE: 'staging' } });
  let r = run('update', 'state'); assert.strictEqual(r.status, 0); assert.match(r.stdout, /No update has run yet\.[\s\S]*Role: staging \(MUSE_ROLE\)\.  Paused: no\.  Open requests: 0\./);
  assert.match(run('update', 'pause').stdout, /Paused/); assert.match(run('update', 'state').stdout, /Paused: yes/);
  assert.match(run('update', 'resume').stdout, /Resumed/); assert.match(run('update', 'state').stdout, /Paused: no/);
  assert.match(run('approvals').stdout, /No requests\./);
  r = run('approve', 'nope-nope-nope'); assert.strictEqual(r.status, 1); assert.match(r.stderr, /No such request/);
  r = run('update', 'bogus'); assert.strictEqual(r.status, 1); assert.match(r.stderr, /Usage: muse ops update/);
  const bad = spawnSync(process.execPath, ['--no-warnings', OPS, 'update', 'state'], { encoding: 'utf8', env: { ...process.env, QUARRY_HOME: home, MUSE_ROLE: 'prod' } });
  assert.strictEqual(bad.status, 1); assert.match(bad.stderr, /"dev" or "staging"/);
});

test('update: on staging the commit time, not the file time, says when a note was last edited', async () => {
  const w = world([[1, 'A', 40, JUST]]), jobs = fakeJobs(w);   // the file looks two minutes old, because git has just fetched it
  const s = await U.runUpdate(deps(w, jobs, { editedAt: () => NOW - 3 * 3600000 }));
  assert.deepStrictEqual(jobs.calls.map(c => c.task), ['refresh', 'refresh-process'], 'committed three hours ago: it is settled');
  assert.strictEqual(s.state, 'current');
  const w2 = world([[1, 'A', 40, QUIET]]), j2 = fakeJobs(w2), s2 = await U.runUpdate(deps(w2, j2, { editedAt: () => NOW - 60000 }));
  assert.deepStrictEqual([s2.state, s2.action], ['waiting', 'wait'], 'committed a minute ago: it still waits, whatever the file says');
  const w3 = world([[1, 'A', 40, JUST]]), j3 = fakeJobs(w3), s3 = await U.runUpdate(deps(w3, j3, { editedAt: () => null }));
  assert.strictEqual(s3.action, 'wait', 'git cannot say: the file time is the fallback');
});

test('waiting: the lined-up notes with title, kind, when changed and a couple of lines to jog the memory', () => {
  const w = world([[1, 'Kyoto trip', 40, QUIET], [2, 'Tiny', 2, QUIET], [3, 'Ramen', 60, JUST]]);
  fs.writeFileSync(path.join(w.root, 'Kyoto trip.md'), '---\ntags: [travel]\n---\n# Kyoto trip\n\nThe night train leaves at nine.\nBook the ryokan early.\nMore text.\n');
  fs.writeFileSync(path.join(w.root, 'Ramen.md'), 'Tonkotsu needs a day of simmering.\n');
  const r = U.waiting({ db: w.db, root: w.root, editedAt: rel => (rel === 'Ramen.md' ? NOW - 600000 : null) });
  assert.strictEqual(r.total, 2, 'a note under 3 words is not work and is not listed');
  assert.deepStrictEqual(r.items.map(i => i.title), ['Ramen', 'Kyoto trip'], 'newest change first');
  assert.strictEqual(r.items[0].title, 'Ramen'); assert.strictEqual(r.items[0].changedAt, new Date(NOW - 600000).toISOString());
  const k = r.items.find(i => i.title === 'Kyoto trip'); assert.strictEqual(k.kind, 'new'); assert.strictEqual(k.snippet, 'Kyoto trip / The night train leaves at nine.', 'front matter skipped, heading marks removed, two lines');
  assert.strictEqual(U.waiting({ db: w.db, root: w.root, limit: 1 }).items.length, 1); assert.strictEqual(U.waiting({ db: w.db, root: w.root, limit: 1 }).total, 2);
  assert.strictEqual(U.snippet(w.root, '../outside.md'), '', 'a path outside the vault copy gives nothing');
});

test('settings: the update\'s provider comes from the environment, then muse.yaml, else gemini; an unknown one names where it came from', () => {
  assert.strictEqual(P.settings({ env: {}, config: {} }).provider, 'gemini');
  assert.strictEqual(P.settings({ env: {}, config: { update: { provider: 'claude' } } }).provider, 'claude');
  assert.strictEqual(P.settings({ env: { MUSE_UPDATE_PROVIDER: 'grok' }, config: { update: { provider: 'claude' } } }).provider, 'grok', 'the environment wins');
  assert.throws(() => P.settings({ env: { MUSE_UPDATE_PROVIDER: 'gpt' }, config: {} }), /MUSE_UPDATE_PROVIDER must be one of gemini, claude, grok, openrouter; it is "gpt"/);
  assert.throws(() => P.settings({ env: {}, config: { update: { provider: 'x' } } }), /muse\.yaml update\.provider must be one of/);
});

test('update: the paid steps run with the provider the settings name', async () => {
  const w = world(), jobs = fakeJobs(w), s = await U.runUpdate(deps(w, jobs, { settings: P.settings({ env: { MUSE_UPDATE_PROVIDER: 'claude' }, config: {} }) }));
  assert.strictEqual(s.state, 'current'); assert.strictEqual(jobs.calls.find(c => c.task === 'refresh-process').params.provider, 'claude');
});
