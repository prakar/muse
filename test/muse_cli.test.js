'use strict';
// The `muse` command line (code/muse_cli.js). Nothing here touches systemd or the network: every process and request goes through a fake that records it.
const test = require('node:test'), assert = require('node:assert'), path = require('node:path'), fs = require('node:fs'), { spawnSync } = require('node:child_process');
const M = require('../code/muse_cli');

const staging = { role: 'staging', source: 'test' }, dev = { role: 'dev', source: 'test' };
function rig({ role = staging, status = {}, health = [200], jobs = [], env = {}, freshness = undefined } = {}) {
  const calls = [], out = [], err = [], gets = [];
  const spawn = (cmd, args, o) => {
    calls.push({ cmd, args, o });
    if (cmd === 'systemctl') { const verb = args[1]; return { status: status[verb] || 0, stdout: verb === 'is-active' ? (status.active || 'active\n') : verb === 'show' ? 'MainPID=123\nActiveEnterTimestamp=Sun 2026-12-27 03:40:00 IST\n' : '', stderr: status.stderr || '' }; }
    if (cmd === 'journalctl') return { status: 0, stdout: '', stderr: '' };
    if (args.includes('--test')) return { status: status['--test'] || 0, stdout: status['--test'] ? '# tests 5\n# pass 4\n# fail 1\nnot ok 3 - something\n' : '# tests 5\n# pass 5\n# fail 0\n# skipped 0\n', stderr: '' };
    const script = args.find(a => /\.js$/.test(a)) || ''; return { status: status[path.basename(script)] || 0, stdout: '# tests 5\n# pass 5\n# fail 0\n# skipped 0\n', stderr: '' };
  };
  const get = async u => { gets.push(u); if (/\/api\/admin\/status/.test(u)) return { status: freshness === undefined ? 0 : 200, body: JSON.stringify({ freshness }) }; const s = health.length > 1 ? health.shift() : health[0]; return { status: s, body: s === 200 ? '{"version":"nug-v6","notes":1234}' : '' }; };
  const ctx = { env, role, out: s => out.push(s), err: s => err.push(s), spawn, get, running: () => jobs, sleep: async () => {} };
  const go = argv => M.run(argv, ctx);
  const systemctl = () => calls.filter(c => c.cmd === 'systemctl');
  return { go, calls, out, err, gets, systemctl, ctx };
}
const ran = (calls, file) => calls.some(c => c.args.some(a => String(a).endsWith(file)));

test('no word, or an unknown word, prints usage, exits 2 and starts nothing', async () => {
  for (const argv of [[], ['frobnicate']]) { const r = rig(); assert.strictEqual(await r.go(argv), 2); assert.strictEqual(r.calls.length, 0); }
  const r = rig(); assert.strictEqual(await r.go(['help']), 0); assert.match(r.out.join('\n'), /muse ops|ops {7}/); assert.match(r.out.join('\n'), /restart/);
});

test('ops, update and the approval commands go to muse_ops.js with the same words', async () => {
  const r = rig(); await r.go(['ops', 'run', 'refresh', '--go']); await r.go(['update', '--now']); await r.go(['approve', 'abc']); await r.go(['approvals']);
  const argvs = r.calls.map(c => c.args.slice(1)); // drop --no-warnings
  assert.deepStrictEqual(argvs[0], [path.join('code', 'muse_ops.js'), 'run', 'refresh', '--go']);
  assert.deepStrictEqual(argvs[1], [path.join('code', 'muse_ops.js'), 'update', '--now']);
  assert.deepStrictEqual(argvs[2], [path.join('code', 'muse_ops.js'), 'approve', 'abc']);
  assert.deepStrictEqual(argvs[3], [path.join('code', 'muse_ops.js'), 'approvals']);
});

test('the file commands go to the inventory with their flag; pack needs new or check', async () => {
  const r = rig(); await r.go(['audit']); await r.go(['why', 'code/x.js']); await r.go(['trim', '--go', '--expect', '3']); await r.go(['integrity']);
  assert.deepStrictEqual(r.calls.map(c => c.args.slice(1)), [[path.join('code', 'inventory.js'), '--check'], [path.join('code', 'inventory.js'), '--why', 'code/x.js'], [path.join('code', 'inventory.js'), '--trim', '--go', '--expect', '3'], [path.join('code', 'muse_integrity.js')]]);
  const p = rig(); assert.strictEqual(await p.go(['pack', 'bogus']), 2); assert.match(p.err.join(), /Usage: muse pack/); assert.strictEqual(p.calls.length, 0);
});

test('drift runs the three checks and fails if any fails; check adds the tests', async () => {
  const ok = rig(); assert.strictEqual(await ok.go(['drift']), 0); assert.deepStrictEqual(ok.out, ['== Muse map vs code', '== Heuristic registry', '== File inventory']);
  const bad = rig({ status: { 'muse_map_check.js': 1 } }); assert.strictEqual(await bad.go(['drift']), 1); assert.strictEqual(bad.calls.length, 3, 'a failure does not hide the others');
  const full = rig(); assert.strictEqual(await full.go(['check']), 0); assert.match(full.out.join('\n'), /== Tests[\s\S]*Gate passed/);
  assert.ok(full.calls.at(-1).args.includes('--test') && full.calls.at(-1).args.some(a => /muse_cli\.test\.js$/.test(a)), 'the tests are listed, not globbed by a shell');
  const red = rig({ status: { '--test': 1 } }); assert.strictEqual(await red.go(['check']), 1); assert.match(red.out.join('\n'), /Tests FAILED/);
});

test('drift --pre-commit is what the git hook runs: the map and the registry only, stopping at the first failure with the hook\'s messages', async () => {
  const ok = rig(); assert.strictEqual(await ok.go(['drift', '--pre-commit']), 0); assert.deepStrictEqual(ok.out, ['pre-commit: Muse map vs code', 'pre-commit: heuristic registry']); assert.strictEqual(ok.calls.length, 2, 'no inventory check');
  const map = rig({ status: { 'muse_map_check.js': 1 } }); assert.strictEqual(await map.go(['drift', '--pre-commit']), 1); assert.strictEqual(map.calls.length, 1, 'it stops at the first failure'); assert.match(map.out.join('\n'), /pre-commit: blocked\. Fix the drift above/);
  const reg = rig({ status: { npm: 0 } }); reg.ctx.spawn = (cmd, args) => { reg.calls.push({ cmd, args }); return { status: cmd === 'npm' ? 1 : 0, stdout: '', stderr: '' }; };
  assert.strictEqual(await reg.go(['drift', '--pre-commit']), 1); assert.match(reg.out.join('\n'), /heuristic registry has drifted: npm run heuristics/);
});

test('status: active and answering is 0; not active is 1; active but silent is 1', async () => {
  const up = rig(); assert.strictEqual(await up.go(['status']), 0); assert.match(up.out.join('\n'), /● muse is active[\s\S]*MainPID=123[\s\S]*answers \(version nug-v6, 1234 notes\)/);
  const down = rig({ status: { active: 'inactive\n' } }); assert.strictEqual(await down.go(['status']), 1); assert.match(down.out.join(), /○ muse is inactive/);
  const mute = rig({ health: [0] }); assert.strictEqual(await mute.go(['status']), 1); assert.match(mute.out.join('\n'), /did not answer/);
});

test('restart: integrity first, then exactly one systemctl restart of the muse unit, then it waits until Muse answers', async () => {
  const r = rig({ health: [0, 0, 200] }); assert.strictEqual(await r.go(['restart']), 0);
  const order = r.calls.map(c => c.cmd === 'systemctl' ? 'systemctl ' + c.args[1] : path.basename(c.args.find(a => /\.js$/.test(a)) || ''));
  assert.deepStrictEqual(order, ['muse_integrity.js', 'systemctl restart']);
  assert.deepStrictEqual(r.systemctl()[0].args, ['--user', 'restart', 'muse']); assert.strictEqual(r.gets.length, 3, 'it kept asking until Muse answered'); assert.match(r.out.join('\n'), /✓ muse restarted and answers/);
});

test('restart: a failed integrity check (exit 2) stops it before systemd; exit 3 (no database yet) does not; --force overrides', async () => {
  const bad = rig({ status: { 'muse_integrity.js': 2 } }); assert.strictEqual(await bad.go(['restart']), 1); assert.strictEqual(bad.systemctl().length, 0); assert.match(bad.err.join(), /NOT restarted/);
  const none = rig({ status: { 'muse_integrity.js': 3 } }); assert.strictEqual(await none.go(['restart']), 0); assert.strictEqual(none.systemctl().length, 1);
  const forced = rig({ status: { 'muse_integrity.js': 2 } }); assert.strictEqual(await forced.go(['restart', '--force']), 0); assert.strictEqual(forced.systemctl().length, 1);
});

test('restart: refused while a database job is running, unless forced; a restart that does not come back says how to roll back', async () => {
  const jobs = [{ id: 'j1', title: 'Bring Muse up to date' }];
  const busy = rig({ jobs }); assert.strictEqual(await busy.go(['restart']), 1); assert.strictEqual(busy.calls.length, 0, 'nothing ran, not even the integrity check'); assert.match(busy.err.join(), /Bring Muse up to date.*--force/);
  const forced = rig({ jobs }); assert.strictEqual(await forced.go(['restart', '--force']), 0);
  const dead = rig({ health: [0] }); assert.strictEqual(await dead.go(['restart']), 1); assert.match(dead.err.join(), /muse_deploy\.sh --rollback/);
  const nosys = rig({ status: { restart: 1, stderr: 'Unit muse.service not found.' } }); assert.strictEqual(await nosys.go(['restart']), 1); assert.match(nosys.err.join(), /could not restart muse: Unit muse\.service not found/);
});

test('the service commands can only ever run systemctl --user VERB muse, with an allowed verb', async () => {
  const r = rig(); for (const w of [['status'], ['start'], ['stop'], ['restart'], ['restart', '--force'], ['logs']]) await r.go(w);
  assert.ok(r.systemctl().length >= 5);
  r.systemctl().forEach(c => { assert.strictEqual(c.args[0], '--user'); assert.ok(M.VERBS.has(c.args[1]), c.args[1]); assert.strictEqual(c.args[2], 'muse'); assert.ok(!c.args.includes('sudo')); });
  assert.strictEqual(r.calls.filter(c => c.cmd === 'journalctl').every(c => c.args.join(' ').startsWith('--user -u muse ')), true);
  assert.deepStrictEqual([...M.VERBS].sort(), ['is-active', 'restart', 'show', 'start', 'stop']);
  const other = rig({ env: { MUSE_SERVICE: 'ptrg-backend' } }); await other.go(['restart']); assert.strictEqual(other.systemctl()[0].args[2], 'muse', 'an environment variable cannot point it at another unit');
});

test('on a dev machine the service commands and the viewer are not run here; on staging commit and hook are refused', async () => {
  for (const w of ['status', 'start', 'stop', 'restart', 'logs']) { const r = rig({ role: dev }); assert.strictEqual(await r.go([w]), 2, w); assert.strictEqual(r.calls.length, 0, w); assert.match(r.err.join(), /dev machine/); }
  for (const w of ['commit', 'hook']) { const r = rig(); assert.strictEqual(await r.go([w, 'msg']), 2); assert.strictEqual(r.calls.length, 0); assert.match(r.err.join(), /never commits code/); }
  const o = rig(); assert.strictEqual(await o.go(['open']), 2); assert.match(o.err.join(), /no browser/);
});

test('logs: the line count and --follow reach journalctl', async () => {
  const r = rig(); await r.go(['logs', '-n', '50', '--follow']); assert.deepStrictEqual(r.calls[0].args, ['--user', '-u', 'muse', '-n', '50', '--no-pager', '-f']);
});

test('the shim finds the repo from any folder and runs the real command line', () => {
  const shim = path.join(__dirname, '..', 'bin', 'muse'); assert.ok(fs.existsSync(shim), 'bin/muse exists'); assert.ok(fs.statSync(shim).mode & 0o111, 'and is executable');
  const r = spawnSync('sh', [shim, 'help'], { cwd: require('node:os').tmpdir(), encoding: 'utf8', env: { ...process.env, MUSE_ROLE: 'staging' } });
  assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /muse <command>[\s\S]*restart/);
  const bad = spawnSync('sh', [shim, 'nope'], { cwd: require('node:os').tmpdir(), encoding: 'utf8', env: { ...process.env, MUSE_ROLE: 'staging' } }); assert.strictEqual(bad.status, 2);
});

test('update --restart restarts only the muse service, and only when Muse is behind the database', async () => {
  const stale = { stale: true, newFacts: 3, newWordplay: 0, newDuplicateFlags: 0 }, fresh = { stale: false, newFacts: 0, newWordplay: 0, newDuplicateFlags: 0 };
  const a = rig({ freshness: stale }); assert.strictEqual(await a.go(['update', '--restart']), 0);
  assert.deepStrictEqual(a.calls.filter(c => c.cmd !== 'systemctl').map(c => c.args.slice(1, 3)).slice(0, 1), [[path.join('code', 'muse_ops.js'), 'update']], 'the flag is not passed on to the update');
  assert.deepStrictEqual(a.systemctl().map(c => c.args), [['--user', 'restart', 'muse']]); assert.match(a.out.join('\n'), /behind the database \(3 new facts/);
  const b = rig({ freshness: fresh }); assert.strictEqual(await b.go(['update', '--restart']), 0); assert.strictEqual(b.systemctl().length, 0); assert.match(b.out.join('\n'), /no restart needed/);
  const c = rig({ freshness: undefined }); assert.strictEqual(await c.go(['update', '--restart']), 0); assert.strictEqual(c.systemctl().length, 0, 'cannot tell: no restart');
  const d = rig({ freshness: stale, status: { 'muse_ops.js': 1 } }); assert.strictEqual(await d.go(['update', '--restart']), 1); assert.strictEqual(d.systemctl().length, 0, 'a blocked update restarts nothing');
  const e = rig({ freshness: stale, jobs: [{ title: 'Extract', id: 'j1' }] }); assert.strictEqual(await e.go(['update', '--restart']), 1); assert.strictEqual(e.systemctl().length, 0, 'never while a database job runs');
  const f = rig({ role: dev, freshness: stale }); assert.strictEqual(await f.go(['update', '--restart']), 2); assert.strictEqual(f.systemctl().length, 0);
});
