'use strict';
// The first step of an update on a staging machine: bring the real vault up to date from its git remote with a fast-forward only. A dev machine never does it.
// Real git, local folders only (a bare "remote" and two clones), so no network. See code/lib/machine_role.js and fetchVault in code/lib/ops_internal.js.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const R = require('../code/lib/machine_role'), I = require('../code/lib/ops_internal'), Cat = require('../code/lib/ops_catalogue');
const OPS = path.join(__dirname, '..', 'code', 'muse_ops.js');

const GENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd, ...args) => { const o = spawnSync('git', args, { cwd, encoding: 'utf8', env: GENV }); assert.strictEqual(o.status, 0, 'git ' + args.join(' ') + ': ' + o.stderr); return o.stdout.trim(); };
const commit = (clone, file, text, msg) => { fs.mkdirSync(path.dirname(path.join(clone, file)), { recursive: true }); fs.writeFileSync(path.join(clone, file), text); git(clone, 'add', '-A'); git(clone, 'commit', '-q', '-m', msg); };

// A bare remote, the staging vault checkout (its src is the knowledge folder inside it), and a second clone that plays "the Mac" pushing new notes.
function world() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-fetch-')), remote = path.join(base, 'remote.git'), vault = path.join(base, 'md-vaults'), mac = path.join(base, 'mac');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote); git(base, 'clone', '-q', remote, mac); commit(mac, 'knowledge/A.md', 'first', 'first'); git(mac, 'push', '-q', 'origin', 'HEAD:main');
  git(base, 'clone', '-q', '-b', 'main', remote, vault);
  return { base, remote, vault, mac, src: path.join(vault, 'knowledge') };
}
const logs = () => { const l = []; return { l, log: s => l.push(s) }; };
const staging = { role: 'staging', source: 'test' };

test('machine role: the environment wins, then muse.yaml, then dev; an unknown value is an error', () => {
  assert.deepStrictEqual(R.machineRole({ env: {}, config: {} }), { role: 'dev', source: 'default' });
  assert.deepStrictEqual(R.machineRole({ env: {}, config: { role: 'staging' } }), { role: 'staging', source: 'muse.yaml' });
  assert.deepStrictEqual(R.machineRole({ env: { MUSE_ROLE: 'Dev' }, config: { role: 'staging' } }), { role: 'dev', source: 'MUSE_ROLE' }, 'the environment wins, in any case');
  assert.throws(() => R.machineRole({ env: { MUSE_ROLE: 'prod' }, config: {} }), /"dev" or "staging".*"prod"/, 'a typo is refused, not guessed');
});

test('a dev machine never fetches, and needs no git checkout to say so', () => {
  const o = logs(), r = I.fetchVault({ src: os.tmpdir(), go: true, role: { role: 'dev', source: 'default' }, log: o.log });
  assert.strictEqual(r.skipped, true); assert.match(o.l.join('\n'), /Skipped: this machine's role is "dev"/);
});

test('staging: the check lists what would arrive and changes nothing; the real run fast-forwards; then it is up to date', () => {
  const w = world(); commit(w.mac, 'knowledge/B.md', 'second', 'add B'); commit(w.mac, 'knowledge/C.md', 'third', 'add C'); git(w.mac, 'push', '-q', 'origin', 'HEAD:main');
  const before = git(w.vault, 'rev-parse', 'HEAD');
  const dry = logs(); assert.strictEqual(I.fetchVault({ src: w.src, go: false, role: staging, log: dry.log }).incoming, 2);
  assert.match(dry.l.join('\n'), /A real run would bring in 2 commit\(s\)/); assert.match(dry.l.join('\n'), /add B/);
  assert.strictEqual(git(w.vault, 'rev-parse', 'HEAD'), before, 'the check moves nothing');
  assert.ok(!fs.existsSync(path.join(w.src, 'B.md')), 'and no note arrives');
  const real = logs(); assert.strictEqual(I.fetchVault({ src: w.src, go: true, role: staging, log: real.log }).incoming, 2);
  assert.match(real.l.join('\n'), /Fetched 2 commit\(s\)/); assert.ok(fs.existsSync(path.join(w.src, 'B.md')) && fs.existsSync(path.join(w.src, 'C.md')));
  const again = logs(); assert.strictEqual(I.fetchVault({ src: w.src, go: true, role: staging, log: again.log }).incoming, 0); assert.match(again.l.join('\n'), /up to date/);
});

test('staging refuses, with the reason: local commits the remote lacks, no checkout, no upstream', () => {
  const w = world(); commit(w.vault, 'knowledge/Local.md', 'local', 'local only');
  assert.throws(() => I.fetchVault({ src: w.src, go: true, role: staging, log() {} }), /1 commit\(s\) that origin\/main does not have.*fast-forward/s);
  assert.throws(() => I.fetchVault({ src: os.tmpdir(), go: true, role: staging, log() {} }), /not inside a git checkout/);
  const x = world(); git(x.vault, 'branch', '-q', 'lonely'); git(x.vault, 'checkout', '-q', 'lonely');
  assert.throws(() => I.fetchVault({ src: x.src, go: true, role: staging, log() {} }), /no upstream branch/);
});

test('local edits to tracked files are reported and left alone; a conflicting fast-forward fails without touching them', () => {
  const w = world(); commit(w.mac, 'knowledge/A.md', 'changed on the mac', 'edit A'); git(w.mac, 'push', '-q', 'origin', 'HEAD:main');
  fs.writeFileSync(path.join(w.src, 'A.md'), 'my local edit');
  const o = logs(); assert.throws(() => I.fetchVault({ src: w.src, go: true, role: staging, log: o.log }), /fast-forward failed/);
  assert.match(o.l.join('\n'), /1 tracked file\(s\).*local changes/); assert.strictEqual(fs.readFileSync(path.join(w.src, 'A.md'), 'utf8'), 'my local edit', 'your edit is still there');
});

test('the internal step works through muse_ops: staging fetches, a failure exits 1 with the message, dev skips', () => {
  const w = world(), run = (env, ...a) => spawnSync(process.execPath, ['--no-warnings', OPS, '_do', 'fetch-vault', ...a], { encoding: 'utf8', env: { ...GENV, ...env } });
  commit(w.mac, 'knowledge/B.md', 'b', 'add B'); git(w.mac, 'push', '-q', 'origin', 'HEAD:main');
  const ok = run({ MUSE_ROLE: 'staging' }, 'go', w.src); assert.strictEqual(ok.status, 0, ok.stderr); assert.match(ok.stdout, /Fetched 1 commit/);
  const nope = run({ MUSE_ROLE: 'staging' }, 'go', os.tmpdir()); assert.strictEqual(nope.status, 1); assert.match(nope.stderr, /not inside a git checkout/);
  const dev = run({ MUSE_ROLE: 'dev' }, 'go', os.tmpdir()); assert.strictEqual(dev.status, 0); assert.match(dev.stdout, /Skipped/);
});

test('the update tasks: refresh starts with the fetch step, and re-processing edited notes ends with the same free tail as processing new ones', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-chain-')), src = path.join(home, 'real'), dst = path.join(home, 'copy'); fs.mkdirSync(src); fs.mkdirSync(dst);
  const ctx = { home, dbPath: path.join(home, 'vault.db'), version: 'nug-v6', env: { HOME: home, MUSE_VAULT_SRC: src, VAULT_PATH: dst } };
  for (const go of [false, true]) assert.match(Cat.TASK.get('refresh').build({}, go, ctx)[0].label, /^Fetch the vault/, 'the fetch comes before the copy, in the check and in the real run');
  const tail = ['Record duplicate flags', 'Store wordplay', 'Build vectors'];
  const real = Cat.TASK.get('reprocess-edited').build({ provider: 'gemini' }, true, ctx).map(s => s.label), dry = Cat.TASK.get('reprocess-edited').build({ provider: 'gemini' }, false, ctx).map(s => s.label);
  assert.deepStrictEqual(real.slice(-3), tail, 'a real re-process no longer stops after extraction'); assert.ok(!dry.some(l => tail.includes(l)), 'the check stays a check');
  assert.deepStrictEqual(Cat.TASK.get('refresh-process').build({ provider: 'gemini' }, true, ctx).map(s => s.label).slice(-3), tail, 'one definition for both');
  assert.ok(Cat.catalogue().flows.ongoing.groups.some(g => (g.tasks || []).includes('fetch-vault')), 'the new task is reachable from the Admin page');
});
