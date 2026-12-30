'use strict';
// The update board over HTTP and on the page: state, Run now, pause, approvals. The run itself is a stub; its rules are tested in muse_update.test.js.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createServer } = require('../code/lib/muse_server'), K = require('../code/lib/marks'), U = require('../code/lib/muse_update'), P = require('../code/lib/update_policy'), { fakeModel, fakeNotes } = require('./helpers/muse_fake');

test('update endpoints: state, run now, pause and approvals, all behind the X-Muse header', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-upe-')), runs = [], approved = [];
  const facts = { newReady: 2, editedReady: 1, estimateUsd: 0.02, spentTodayUsd: 0, signature: 'sig-1' }, req = U.approvals(home).raise(facts, ['More than 15 notes.']).approval;
  const update = { U: { ...U, runUpdate: async d => { runs.push(d.manual); return { state: 'current' }; }, approve: async (d, id, by) => { approved.push([id, by]); return { jobs: [] }; } }, role: { role: 'staging', source: 'test' }, settings: P.settings({ env: {}, config: {} }), deps: { home } };
  const srv = createServer({ model: fakeModel(), marks: K.open(path.join(home, 'm.jsonl'), 't'), notes: fakeNotes(), version: 't', uiRoot: path.join(__dirname, '..', 'code', 'muse_ui'), admin: { status: () => ({}), runDrift: async () => ({}) }, update });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  const call = (p, method = 'GET', body = null, h = { 'X-Muse': '1' }) => new Promise(r => { const data = body ? JSON.stringify(body) : null;
    const q = http.request({ port, path: p, method, headers: { Host: 'localhost:' + port, ...(data ? { 'Content-Type': 'application/json' } : {}), ...h } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => r({ code: res.statusCode, body: JSON.parse(b) })); }); q.end(data); });
  try {
    assert.strictEqual((await call('/api/admin/update', 'GET', null, {})).code, 403, 'no header, no access');
    assert.deepStrictEqual((await call('/api/needs', 'GET', null, {})).body, { open: 1 }, 'the unread count is open to every reader and carries only a number');
    const s = await call('/api/admin/update'); assert.strictEqual(s.code, 200);
    assert.strictEqual(s.body.role.role, 'staging'); assert.strictEqual(s.body.paused, false); assert.strictEqual(s.body.busy, false); assert.strictEqual(s.body.open.length, 1); assert.strictEqual(s.body.settings.bulkLimit, 15);

    update.role = { role: 'dev', source: 'test' }; assert.strictEqual((await call('/api/admin/update/run', 'POST', { now: true })).code, 409, 'a development machine starts nothing'); update.role = { role: 'staging', source: 'test' };
    assert.strictEqual((await call('/api/admin/update/run', 'POST', { now: true })).code, 202); await new Promise(r => setTimeout(r, 30));
    assert.strictEqual((await call('/api/admin/update/run', 'POST', {})).code, 202); await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(runs, [true, false], 'Run now is a manual run; anything else keeps the quiet period');

    assert.strictEqual((await call('/api/admin/update/pause', 'POST', { paused: 'yes' })).code, 400);
    assert.strictEqual((await call('/api/admin/update/pause', 'POST', { paused: true })).code, 200); assert.strictEqual((await call('/api/admin/update')).body.paused, true);
    assert.strictEqual((await call('/api/admin/update/pause', 'POST', { paused: false })).code, 200); assert.strictEqual((await call('/api/admin/update')).body.paused, false);

    assert.strictEqual((await call('/api/admin/approvals/' + req.id, 'POST', { decision: 'maybe' })).code, 400);
    assert.strictEqual((await call('/api/admin/approvals/no-such-request', 'POST', { decision: 'decline' })).code, 400);
    assert.strictEqual((await call('/api/admin/approvals/' + req.id, 'POST', { decision: 'approve' })).code, 202); await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(approved, [[req.id, 'admin']]);
    const r2 = U.approvals(home).raise({ ...facts, signature: 'sig-2' }, []).approval;
    const d = await call('/api/admin/approvals/' + r2.id, 'POST', { decision: 'decline' }); assert.strictEqual(d.code, 200); assert.strictEqual(d.body.request.status, 'declined');
    assert.strictEqual((await call('/api/admin/approvals/' + r2.id, 'POST', { decision: 'decline' })).code, 400, 'a closed request cannot be decided twice');
  } finally { srv.close(); }
});

test('update board: the headline, the needs-you list and the buttons come from the server state', async () => {
  const D = require('./helpers/mini_dom');
  D.install(); const { updateBoard } = await import('../code/muse_ui/js/views/admin_update.mjs'); const calls = [];
  const view = over => ({ state: { state: 'needs-you', action: 'ask', at: '2026-12-27T14:00:00Z', reasons: ['More than 15 notes are waiting.'] }, paused: false, busy: false, role: { role: 'staging', source: 'muse.yaml' }, settings: { dailyCeilingUsd: 0.25, bulkLimit: 15 },
    open: [{ id: 'req-000001', newReady: 20, editedReady: 0, estimateUsd: 0.04, reasons: ['More than 15 notes.'], expires: '2027-01-03T00:00:00Z' }], ...over });
  let v = view({}); const api = { adminUpdate: async () => v, adminUpdateRun: async n => calls.push(['run', n]), adminUpdatePause: async p => calls.push(['pause', p]), adminApproval: async (id, d) => calls.push([id, d]) };
  const node = await updateBoard({ api }), text = n => D.all(n, () => true).map(e => e.textContent || '').join(' ');
  const t = text(node); assert.ok(/need your OK/.test(t) && /Needs you/.test(t) && /20 notes, about \$0\.04/.test(t) && /Run now/.test(t) && /Pause updates/.test(t) && /staging/.test(t));
  const btn = label => D.all(node, e => e.tag === 'button' && e.textContent.trim() === label)[0], click = b => b.listeners.click[0]({});
  click(btn('Run now')); await new Promise(r => setTimeout(r, 20)); click(btn('Approve')); await new Promise(r => setTimeout(r, 20)); click(btn('Pause updates')); await new Promise(r => setTimeout(r, 20));
  assert.deepStrictEqual(calls, [['run', true], ['req-000001', 'approve'], ['pause', true]]);
  v = view({ waiting: { total: 3, items: [{ id: 41, title: 'Kyoto trip', kind: 'new', changedAt: '2026-12-29T18:00:00Z', snippet: 'The night train leaves at nine.' }, { id: 42, title: 'Ramen', kind: 'edited', changedAt: null, snippet: '' }] }, open: [] });
  const q = await updateBoard({ api }), tq = text(q); assert.ok(/Lined up \(3\)/.test(tq) && /Kyoto trip/.test(tq) && /new, saved/.test(tq) && /The night train leaves at nine\./.test(tq) && /and 1 more/.test(tq) && /edited/.test(tq));
  assert.ok(D.all(q, e => e.tag === 'em' && /night train/.test(e.textContent)).length === 1, 'the lines from the note are in italics');
  assert.ok(D.all(q, e => e.tag === 'a' && e.attrs.href === '#/admin?note=41').length === 1, 'the title opens the note beside the page');
  v = view({ busy: true, progress: [{ title: 'Bring Muse up to date', steps: ['Fetch', 'Copy', 'Index', 'Count'], step: 2 }], open: [] });
  const run = await updateBoard({ api }), tr = text(run); assert.ok(/Update running/.test(tr) && /\u2713 Fetch/.test(tr) && /\u25CF Index/.test(tr) && /Count/.test(tr) && /Ready/.test(tr) && !/already running/.test(tr), 'waypoints show done, current and to come');
  assert.ok(D.all(run, e => e.attrs && e.attrs['aria-current'] === 'step').length === 1, 'one step is marked current');
  v = view({ state: { state: 'current', at: '2026-12-27T14:00:00Z' }, open: [], paused: true });
  const again = await updateBoard({ api }), t2 = text(again); assert.ok(/Updates are paused/.test(t2) && /Resume updates/.test(t2) && !/Needs you/.test(t2));
});
