#!/usr/bin/env node
'use strict';
/**
 * muse: the Muse command line. One source, in the repo, so it is tested and reaches every machine with the code (deploy, pull).
 * The shell only has to find it: bin/muse is a three-line shim, and a machine's zshrc points `muse` at it.
 *
 *   muse ops <command>                  the maintenance tasks (list | describe | run | jobs | logs | cancel)      muse update [--now] | state | pause | resume
 *   muse approvals | approve ID | decline ID                              approval requests for paid work (see `muse update`)
 *   muse audit | why FILE | trim                                          the file inventory       muse integrity   the database against the code
 *   muse drift [--pre-commit] | check                                     the fast audit (--pre-commit: what the git hook runs); the full gate (the audit plus every test)
 *   muse pack new NAME | check NAME                                       profile packs
 *   muse status | start | stop | restart | logs [-n N] [--follow]         the Muse service. Staging only (systemd user unit "muse"); on a dev machine these stay in the shell function (tmux).
 *
 * Boundaries, on purpose:
 *   - The service commands touch ONE thing: `systemctl --user <verb> muse`, verbs limited to is-active, show, start, stop, restart. Never the systemd manager, never
 *     daemon-reload, never another project's unit, never sudo. Anything wider needs the owner, in person.
 *   - `restart` runs the integrity check first, refuses while a database job is running (unless --force), and waits for Muse to answer afterwards.
 *   - The homelab never commits code, so `commit` and `hook` are refused on a staging machine.
 */
const path = require('path'), fs = require('fs'), http = require('http'), cp = require('child_process');
const ROOT = path.join(__dirname, '..');
const UNIT = 'muse';   // the only unit this command will ever touch; MUSE_SERVICE is deliberately ignored here
const VERBS = new Set(['is-active', 'show', 'start', 'stop', 'restart']);

function resolveRole(env) {
  const { machineRole } = require('./lib/machine_role');
  let config = {}; try { config = require('./lib/pack').readConfig(); } catch (e) { /* no muse.yaml: the default role applies */ }
  return machineRole({ env, config });
}
function httpGet(url, timeoutMs = 3000, headers = {}) {
  return new Promise(resolve => {
    const req = http.get(url, { headers }, res => { let b = ''; res.on('data', d => { b += d; if (b.length > 65536) req.destroy(); }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', () => resolve({ status: 0, body: '' })); req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, body: '' }); });
  });
}
function runningDbJobs(env) {
  const home = env.QUARRY_HOME || ROOT, dbPath = env.QUARRY_DB || path.join(home, 'vault.db'), Cat = require('./lib/ops_catalogue');
  return require('./lib/ops_jobs').createJobs({ home, dbPath, version: env.MUSE_VERSION || 'nug-v6', env }).running().filter(j => (Cat.TASK.get(j.task) || {}).group === 'db');
}
function makeCtx(over = {}) {
  const env = over.env || process.env;
  return {
    root: ROOT, env, role: over.role || resolveRole(env),
    out: over.out || (s => process.stdout.write(s + '\n')), err: over.err || (s => process.stderr.write(s + '\n')),
    spawn: over.spawn || ((cmd, args, o = {}) => { const r = cp.spawnSync(cmd, args, { cwd: ROOT, env, encoding: 'utf8', stdio: o.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' }); return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' }; }),
    get: over.get || httpGet, running: over.running || (() => runningDbJobs(env)), sleep: over.sleep || (ms => new Promise(r => setTimeout(r, ms)))
  };
}

const node = (c, script, args = [], o) => c.spawn(process.execPath, ['--no-warnings', script, ...args], o);
// The one door to systemd. A verb outside the list, or a request for any other unit, cannot be expressed.
function sys(c, verb, props = []) {
  if (!VERBS.has(verb)) throw new Error(`muse will not run "systemctl ${verb}": it touches more than the Muse service. That needs the owner.`);
  return c.spawn('systemctl', ['--user', verb, UNIT, ...props], { capture: true });
}
const url = c => `http://127.0.0.1:${c.env.MUSE_PORT || 3005}`;
async function waitUntilUp(c, tries = 20) {
  for (let i = 0; i < tries; i++) { const r = await c.get(url(c) + '/api/meta'); if (r.status === 200) { let m = {}; try { m = JSON.parse(r.body); } catch (e) { /* not JSON */ } return { ok: true, meta: m }; } if (i < tries - 1) await c.sleep(1000); }
  return { ok: false };
}

async function service(c, name, a) {
  if (c.role.role !== 'staging') { c.err(`muse ${name}: on a dev machine this is done by the shell function (tmux). It moves into this command in a later stage.`); return 2; }
  const force = a.includes('--force');
  if (name === 'status') {
    const act = sys(c, 'is-active'), state = act.stdout.trim() || 'unknown', up = state === 'active';
    c.out(up ? '● muse is active' : `○ muse is ${state}`);
    if (up) { sys(c, 'show', ['-p', 'MainPID', '-p', 'ActiveEnterTimestamp']).stdout.trim().split('\n').forEach(l => c.out('  ' + l)); const h = await waitUntilUp(c, 1); c.out(h.ok ? `  ${url(c)} answers (version ${h.meta.version || '?'}, ${h.meta.notes || '?'} notes)` : `  ${url(c)} did not answer (still starting? muse logs)`); return h.ok ? 0 : 1; }
    return 1;
  }
  if (name === 'logs') { const n = a.indexOf('-n') >= 0 ? parseInt(a[a.indexOf('-n') + 1], 10) || 200 : 200; return c.spawn('journalctl', ['--user', '-u', UNIT, '-n', String(n), '--no-pager', ...(a.includes('--follow') ? ['-f'] : [])]).status; }
  if (name === 'stop') { const r = sys(c, 'stop'); c.out(r.status ? '✗ could not stop muse' : '✓ stopped'); return r.status ? 1 : 0; }
  if (name === 'start') { const r = sys(c, 'start'); if (r.status) { c.err('✗ systemctl could not start muse: ' + r.stderr.trim()); return 1; } const h = await waitUntilUp(c); c.out(h.ok ? '✓ muse answers' : '✗ started, but it does not answer yet (muse logs)'); return h.ok ? 0 : 1; }
  // restart
  if (!force) { const jobs = c.running(); if (jobs.length) { c.err(`muse restart: "${jobs[0].title}" is running on the database (${jobs[0].id}). Wait for it, or add --force.`); return 1; } }
  c.out('== Integrity'); const rc = node(c, path.join('code', 'muse_integrity.js')).status;
  if (rc === 2 && !force) { c.err('muse restart: the integrity check failed, so Muse was NOT restarted. Fix as shown above, or add --force.'); return 1; }
  c.out('== Restart'); const r = sys(c, 'restart'); if (r.status) { c.err('✗ systemctl could not restart muse: ' + r.stderr.trim()); return 1; }
  const h = await waitUntilUp(c);
  if (h.ok) { c.out(`✓ muse restarted and answers (version ${h.meta.version || '?'}, ${h.meta.notes || '?'} notes)`); return 0; }
  c.err(`✗ muse restarted but does not answer at ${url(c)}. See: muse logs. To go back to the previous code: bash ~/dev/ops/muse_deploy.sh --rollback`); return 1;
}

// The drift checks, defined once. `drift` runs all three; `drift --pre-commit` (what the git hook runs) runs the first two, the ones a commit must never break, and stops at the first failure.
const CHECKS = {
  map: c => node(c, path.join('code', 'muse_map_check.js')),
  registry: c => c.spawn('npm', ['run', '--silent', 'heuristics:check']),   // the profile's own script, so this file names no profile
  inventory: c => node(c, path.join('code', 'inventory.js'), ['--check', '--code-only'])
};
function drift(c, a = []) {
  if (a.includes('--pre-commit')) {
    for (const [key, title, fix] of [['map', 'Muse map vs code', 'Fix the drift above (or the map), then commit again.'], ['registry', 'heuristic registry', 'The heuristic registry has drifted: npm run heuristics']]) {
      c.out('pre-commit: ' + title); if (CHECKS[key](c).status) { c.out('pre-commit: blocked. ' + fix); return 1; }
    }
    return 0;
  }
  let worst = 0; for (const [key, title] of [['map', 'Muse map vs code'], ['registry', 'Heuristic registry'], ['inventory', 'File inventory']]) { c.out('== ' + title); if (CHECKS[key](c).status) worst = 1; }
  return worst;
}
function check(c) {
  const d = drift(c); c.out('== Tests');
  const files = fs.readdirSync(path.join(c.root, 'test')).filter(f => /\.test\.js$/.test(f)).sort().map(f => path.join('test', f));
  const r = node(c, '--test', files, { capture: true }), lines = (r.stdout + r.stderr).split('\n');
  c.out(lines.filter(l => /^(# |ℹ )(tests|pass|fail|skipped)/.test(l)).join('  ') || '(no summary)');
  if (r.status) { lines.filter(l => /^not ok|^✖/.test(l)).slice(0, 20).forEach(l => c.out(l)); c.out('Tests FAILED.'); }
  else if (!d) c.out('Gate passed.');
  return r.status || d ? 1 : 0;
}
const refuseOnStaging = name => async c => { c.err(c.role.role === 'staging' ? `muse ${name}: the homelab never commits code (the Mac is the source of truth).` : `muse ${name}: on the Mac this is done by the shell function (dotfiles muse-commit.sh).`); return 2; };
// `update --restart` (what the daily timer runs): after the update, restart ONLY the muse service, and only when the running server is behind the database
// (it loads its facts once at start). The restart is the ordinary `muse restart`, so it refuses while a database job runs and checks integrity first.
async function updateAndRestart(c, a) {
  const restart = a.includes('--restart'), rc = await viaOps('update')(c, a.filter(x => x !== '--restart'));
  if (!restart) return rc;
  if (c.role.role !== 'staging') { c.err('muse update --restart: restarting Muse is done on the staging machine.'); return rc || 2; }
  if (rc) { c.out('Not restarting: the update did not end cleanly.'); return rc; }
  const r = await c.get(url(c) + '/api/admin/status', 3000, { 'X-Muse': '1' }); let f = null; try { f = JSON.parse(r.body).freshness; } catch (e) { /* not JSON */ }
  if (!f) { c.out('Could not read whether Muse is behind the database; not restarting.'); return rc; }
  if (!f.stale) { c.out('Muse is up to date with the database: no restart needed.'); return rc; }
  c.out(`Muse is behind the database (${f.newFacts} new facts, ${f.newWordplay} wordplay pairs, ${f.newDuplicateFlags} duplicate flags): restarting the muse service only.`);
  return service(c, 'restart', []);
}
const viaOps = name => async (c, a) => node(c, path.join('code', 'muse_ops.js'), [name, ...a]).status;
const script = (file, pre = []) => async (c, a) => node(c, path.join('code', file), [...pre, ...a]).status;

const COMMANDS = [
  { name: 'ops', help: 'The maintenance tasks: ops list | describe T | run T [--go --expect N] | jobs | logs ID | cancel ID', run: script('muse_ops.js') },
  { name: 'update', help: 'Keep Muse equal to the vault: update [--now] [--restart] | state | pause | resume', run: updateAndRestart },
  { name: 'approvals', help: 'Approval requests for paid work', run: viaOps('approvals') }, { name: 'approve', help: 'approve ID: run the paid work a request names', run: viaOps('approve') }, { name: 'decline', help: 'decline ID', run: viaOps('decline') },
  { name: 'audit', help: 'File inventory check', run: script('inventory.js', ['--check']) }, { name: 'why', help: 'why FILE: its class and who uses it', run: script('inventory.js', ['--why']) }, { name: 'trim', help: 'List what can go (dry run); --go --expect N deletes', run: script('inventory.js', ['--trim']) },
  { name: 'integrity', help: 'The database against the code (read-only)', run: script('muse_integrity.js') },
  { name: 'pack', help: 'pack new NAME | pack check NAME', run: async (c, a) => (a[0] === 'new' ? node(c, path.join('code', 'pack_new.js'), a.slice(1)).status : a[0] === 'check' ? node(c, path.join('code', 'pack_check.js'), a.slice(1)).status : (c.err('Usage: muse pack new <name> | muse pack check <name>'), 2)) },
  { name: 'drift', help: 'Fast audit (about 1 s), changes nothing (--pre-commit: only the two checks a commit must never break)', run: async (c, a) => drift(c, a) }, { name: 'check', help: 'Full gate: the audit plus every test', run: async c => check(c) },
  ...['status', 'start', 'stop', 'restart', 'logs'].map(n => ({ name: n, help: { status: 'Is the Muse service up, and does it answer', start: 'Start the service', stop: 'Stop the service', restart: 'Integrity check, restart, wait for it to answer (--force skips the guards)', logs: 'logs [-n N] [--follow]' }[n] + ' (staging)', run: (c, a) => service(c, n, a) })),
  ...['attach', 'open', '--fg', 'viewer'].map(n => ({ name: n, hidden: true, run: async c => { c.err(`muse ${n}: on a ${c.role.role} machine this is not available here. ${c.role.role === 'staging' ? 'The homelab has no browser: open its address from another machine.' : 'On the Mac, the shell function does it.'}`); return 2; } })),
  { name: 'commit', hidden: true, run: refuseOnStaging('commit') }, { name: 'hook', hidden: true, run: refuseOnStaging('hook') }
];
const usage = () => 'muse <command>\n' + COMMANDS.filter(x => !x.hidden).map(x => '  ' + x.name.padEnd(10) + ' ' + x.help).join('\n') + '\nAn unknown word prints this and does nothing.';

async function run(argv, over = {}) {
  let c; try { c = makeCtx(over); } catch (e) { (over.err || (s => process.stderr.write(s + '\n')))(e.message); return 1; }
  const [name, ...a] = argv;
  if (name === undefined || ['help', '-h', '--help'].includes(name)) { c.out(usage()); return name === undefined ? 2 : 0; }
  const cmd = COMMANDS.find(x => x.name === name);
  if (!cmd) { c.err('✗ Unknown muse command: ' + name + '\n' + usage()); return 2; }
  try { return await cmd.run(c, a); } catch (e) { c.err('✗ ' + e.message); return 1; }
}

module.exports = { run, makeCtx, COMMANDS, UNIT, VERBS, usage };
if (require.main === module) run(process.argv.slice(2)).then(code => process.exit(code), e => { process.stderr.write('✗ ' + (e && e.stack || e) + '\n'); process.exit(1); });
