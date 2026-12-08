'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const I = require('../code/lib/inventory'), { run } = require('../code/inventory');

// A throwaway project: files = { 'rel/path': 'content' }; the manifest says how to claim them.
function project(files, manifest, now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-'));
  Object.entries(files).forEach(([f, s]) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); });
  return I.build(dir, manifest, { files: Object.keys(files).sort(), now: now || new Date('2026-12-01T00:00:00Z') });
}
const kinds = (rep) => rep.errors.map((e) => e.kind + ':' + e.file);
const BASE = { classes: [{ class: 'live', globs: ['src/**'] }, { class: 'test', globs: ['test/**'] }, { class: 'config', globs: ['package.json'] }] };

test('glob: ** crosses folders, * does not', () => {
  assert.ok(I.glob('src/**').test('src/a/b.js')); assert.ok(I.glob('src/*.js').test('src/a.js')); assert.ok(!I.glob('src/*.js').test('src/a/b.js'));
  assert.ok(I.glob('**/x.js').test('x.js')); assert.ok(I.glob('**/x.js').test('a/b/x.js'));
});

test('a file no rule claims, and a file two rules claim, are errors', () => {
  const rep = project({ 'src/a.js': '', 'docs/x.md': '', 'package.json': '{"main":"src/a.js"}' }, { classes: [...BASE.classes, { class: 'doc', globs: ['docs/**'] }, { class: 'data', globs: ['docs/x.md'] }] });
  assert.deepStrictEqual(kinds(rep), ['claimed-twice:docs/x.md']);
  assert.deepStrictEqual(kinds(project({ 'src/a.js': '', 'other.txt': '', 'package.json': '{"main":"src/a.js"}' }, BASE)), ['unclaimed:other.txt']);
});

test('reach follows require, import and file-name strings; unreached and test-only code is reported', () => {
  const rep = project({
    'package.json': JSON.stringify({ scripts: { go: 'node src/main.js --x', test: 'node --test test/*.test.js' } }),
    'src/main.js': "const a = require('./a'); const b = ['tool.js']; import('./c.mjs');", 'src/a.js': '', 'src/tool.js': '', 'src/c.mjs': "import x from './d.mjs'", 'src/d.mjs': '',
    'src/dead.js': "require('./dead2')", 'src/dead2.js': '', 'src/onlytest.js': '', 'test/a.test.js': "require('../src/onlytest')"
  }, BASE);
  assert.deepStrictEqual(kinds(rep).sort(), ['unreachable:src/dead.js', 'unreachable:src/dead2.js', 'unreachable:src/onlytest.js']);
  assert.match(rep.errors.find((e) => e.file === 'src/onlytest.js').msg, /only tests reach/);
  assert.strictEqual(rep.reach.get('src/tool.js'), 'live'); assert.strictEqual(rep.reach.get('src/d.mjs'), 'live');
});

test('comments do not make a file live; html, css and pointer json do', () => {
  const rep = project({
    'package.json': '{}', 'src/index.html': '<script type="module" src="/js/m.mjs"></script><link rel="stylesheet" href="css/a.css">',
    'src/js/m.mjs': "// import './ghost.mjs'\nimport './n.mjs'", 'src/js/n.mjs': "load('pack.json')", 'src/js/ghost.mjs': '', 'src/css/a.css': "@import 'b.css'; .x { background: url(i.png) }", 'src/css/b.css': '', 'src/css/i.png': '',
    'pack.json': '{"files": {"g": "data/g.json"}}', 'data/g.json': '{}'
  }, { entrypoints: [{ path: 'src/index.html' }], scanJson: ['pack.json'], classes: [...BASE.classes, { class: 'data', globs: ['data/**', 'pack.json'], reach: false }] });
  assert.deepStrictEqual(kinds(rep), ['unreachable:src/js/ghost.mjs']);
  assert.ok(rep.appReach.has('src/css/b.css')); assert.ok(rep.appReach.has('data/g.json'));
});

test('lab entries need a reason and a future date', () => {
  const files = { 'package.json': '{}', 'src/l.js': '' }, lab = (x) => ({ classes: [{ class: 'lab', globs: ['src/**'], ...x }, { class: 'config', globs: ['package.json'] }] });
  assert.deepStrictEqual(kinds(project(files, lab({}))), ['lab-undated:']);
  assert.deepStrictEqual(kinds(project(files, lab({ why: 'trial', expires: '2026-11-30' }))), ['lab-expired:']);
  assert.deepStrictEqual(kinds(project(files, lab({ why: 'trial', expires: '2026-12-31' }))), []);
});

test('a rule or entry point that matches nothing is warned about', () => {
  const rep = project({ 'package.json': '{}', 'src/a.js': '' }, { entrypoints: [{ path: 'src/a.js' }, { path: 'nope.js' }], classes: [...BASE.classes, { class: 'doc', globs: ['docs/**'] }] });
  assert.deepStrictEqual(rep.warnings.map((w) => w.kind).sort(), ['dead-entry', 'dead-rule', 'dead-rule']);
});

// Tracked files only: a stray file on a deploy machine must not stop `npm test` there. `npm run inventory` also sees new, uncommitted files.
test('this project: every tracked file is claimed once and every live file is reached', () => {
  const { rep } = run({ trackedOnly: true, codeOnly: true });
  assert.deepStrictEqual(rep.errors.map((e) => e.kind + ' ' + (e.file || e.msg)), []);
});

// ---- runtime files and trim ----
const DAY = 864e5, NOW = new Date('2026-12-08T00:00:00Z');
const ago = (d) => ({ isFile: () => true, size: 1000, mtimeMs: NOW - d * DAY });
function runtimeOf(files, rules) { return I.runtime('/nowhere', { runtime: { skip: ['node_modules/**'], rules } }, { ignored: Object.keys(files), stat: (f) => files[f], now: NOW }); }

test('runtime: keep is never listed; keepNewest holds the newest N whatever their age, then maxAgeDays decides', () => {
  const r = runtimeOf({ 'db': ago(0), 'b-1': ago(2), 'b-2': ago(40), 'b-3': ago(60), 'b-4': ago(90), 'b-5': ago(5), 'node_modules/x': ago(1) },
    [{ globs: ['db'], why: 'the database', keep: true }, { globs: ['b-*'], why: 'copies', keepNewest: 2, maxAgeDays: 30 }]);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.candidates.map((c) => c.file).sort(), ['b-2', 'b-3', 'b-4']);          // b-1 and b-5 are the newest two; b-2.. are older than 30 days
  assert.ok(r.candidates.every((c) => c.reversible === false && c.bin === 'runtime'));
});

test('runtime: scratch is always listed; maxAgeDays alone lists only the old; a file no rule names is an error', () => {
  const r = runtimeOf({ '.DS_Store': ago(0), 'a.log': ago(3), 'b.log': ago(45), 'stray.bin': ago(1) },
    [{ globs: ['.DS_Store'], why: 'metadata', scratch: true }, { globs: ['*.log'], why: 'logs', maxAgeDays: 30 }]);
  assert.deepStrictEqual(r.candidates.map((c) => c.file).sort(), ['.DS_Store', 'b.log']);
  assert.deepStrictEqual(r.errors.map((e) => e.kind + ':' + e.file), ['unclaimed-runtime:stray.bin']);
});

test('runtime: a rule without a reason, and a file two rules name, are errors', () => {
  const r = runtimeOf({ 'x': ago(1) }, [{ globs: ['x'], keep: true }, { globs: ['x'], why: 'again', keep: true }]);
  assert.deepStrictEqual(r.errors.map((e) => e.kind).sort(), ['claimed-twice', 'rule-undocumented']);
});

test('source candidates: unreached code, expired lab files, and the tests left with nothing to test', () => {
  const rep = project({
    'package.json': JSON.stringify({ scripts: { go: 'node src/main.js' } }), 'src/main.js': '', 'src/orphan.js': '', 'lab/old.js': '', 'lab/spare.js': '',
    'test/orphan.test.js': "require('../src/orphan')", 'test/old.test.js': "require('../lab/old')", 'test/main.test.js': "require('../src/main'); require('../src/orphan')"
  }, { classes: [...BASE.classes, { class: 'lab', globs: ['lab/**'], why: 'trial', expires: '2026-11-01' }] });
  const c = I.sourceCandidates(rep);
  assert.deepStrictEqual(c.map((x) => x.file), ['lab/old.js', 'lab/spare.js', 'src/orphan.js', 'test/old.test.js', 'test/orphan.test.js']);   // test/main.test.js stays: it still tests src/main.js
  assert.ok(c.every((x) => x.bin === 'source' && x.reversible));
});

test('trim --go needs the right count and, for source files, a clean git tree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-')), sh = (a) => require('node:child_process').execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  sh(['init', '-q']); fs.writeFileSync(path.join(dir, 'gone.js'), 'x'); fs.writeFileSync(path.join(dir, 'old.bak'), 'xx');
  sh(['add', 'gone.js']); sh(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'one']);
  const c = [{ bin: 'source', file: 'gone.js', bytes: 1, why: 't', reversible: true }, { bin: 'runtime', file: 'old.bak', bytes: 2, why: 't', reversible: false }], quiet = () => {};
  assert.deepStrictEqual(I.apply(dir, c, { go: false, log: quiet }).deleted, []);                      // dry run deletes nothing
  assert.throws(() => I.apply(dir, c, { go: true, expect: 1, log: quiet }), /--expect/);               // wrong count
  fs.writeFileSync(path.join(dir, 'gone.js'), 'changed');
  assert.throws(() => I.apply(dir, c, { go: true, expect: 2, log: quiet }), /uncommitted/);            // dirty source file
  assert.ok(fs.existsSync(path.join(dir, 'gone.js')) && fs.existsSync(path.join(dir, 'old.bak')));
  sh(['checkout', 'gone.js']);
  assert.deepStrictEqual(I.apply(dir, c, { go: true, expect: 2, log: quiet }).deleted.sort(), ['gone.js', 'old.bak']);
  assert.ok(!fs.existsSync(path.join(dir, 'gone.js')) && !fs.existsSync(path.join(dir, 'old.bak')));
});

test('this project: no ignored file is without a runtime rule', () => {
  const { rt } = run({ trackedOnly: true });
  assert.deepStrictEqual(rt.errors.map((e) => e.kind + ' ' + e.file), []);
});
