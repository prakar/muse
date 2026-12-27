'use strict';
// A note excludes itself from Muse with the frontmatter property quarry_exclude: true (a checkbox in Obsidian). quarry_exclude in the database follows it, a flag set by hand
// is never cleared by the absence of the property, and integrity names the notes that still depend on a hand-set flag. See code/lib/exclude_flag.js.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const X = require('../code/lib/exclude_flag');
const INDEXER = path.join(__dirname, '..', 'code', 'indexer.js'), MIGRATE = path.join(__dirname, '..', 'code', 'migrate.js');

test('fromFrontmatter: a ticked box excludes; unticked, missing or odd values do not', () => {
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: 'true' }), true);
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: ' True ' }), true);
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: '"true"' }), true);
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: 'false' }), false);
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: '' }), false);
  assert.strictEqual(X.fromFrontmatter({ quarry_exclude: 'maybe' }), false);
  assert.strictEqual(X.fromFrontmatter({ tags: '[a]' }), false);
  assert.strictEqual(X.fromFrontmatter(null), false); assert.strictEqual(X.fromFrontmatter(undefined), false);
});

function mem() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE vault_notes (id INTEGER PRIMARY KEY, rel_path TEXT, quarry_exclude INTEGER DEFAULT 0, exclude_source TEXT);");
  const ins = db.prepare('INSERT INTO vault_notes (id, rel_path, quarry_exclude, exclude_source) VALUES (?,?,?,?)');
  ins.run(1, '2021/Plain.md', 0, null); ins.run(2, '2021/Hand set.md', 1, 'manual'); ins.run(3, '2021/Art MOC.md', 0, null); ins.run(4, '2021/Old v1 flag.md', 1, null);
  return db;
}
const row = (db, id) => db.prepare('SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE id = ?').get(id);

test('apply: the property excludes, removing it clears only what the note set, a hand-set flag survives', () => {
  const db = mem();
  assert.strictEqual(X.apply(db, 1, true), 'excluded'); assert.deepStrictEqual({ ...row(db, 1) }, { q: 1, s: 'note' });
  assert.strictEqual(X.apply(db, 1, true), 'unchanged', 'repeating changes nothing');
  assert.strictEqual(X.apply(db, 1, false), 'cleared'); assert.deepStrictEqual({ ...row(db, 1) }, { q: 0, s: null }, 'property removed in Obsidian: the note is back');
  assert.strictEqual(X.apply(db, 2, false), 'unchanged'); assert.strictEqual(row(db, 2).q, 1, 'a manual flag is never cleared by a missing property');
  assert.strictEqual(X.apply(db, 4, false), 'unchanged'); assert.strictEqual(row(db, 4).q, 1, 'neither is a v1 flag that has no source recorded');
  assert.strictEqual(X.apply(db, 2, true), 'excluded'); assert.strictEqual(row(db, 2).s, 'note', 'ticking the box on a hand-set note hands ownership to the note');
  assert.strictEqual(X.apply(db, 2, false), 'cleared', 'and from then on unticking it un-excludes the note');
});

test('report: the notes that depend on a hand-set flag, and the MOC-named notes that are not excluded', () => {
  const db = mem(), r = X.report(db);
  assert.deepStrictEqual(r.manual, ['2021/Hand set.md', '2021/Old v1 flag.md']); assert.deepStrictEqual(r.mocUnflagged, ['2021/Art MOC.md']);
  assert.strictEqual(r.excluded, 2); assert.strictEqual(r.byNote, 0);
  X.apply(db, 2, true); X.apply(db, 4, true); X.apply(db, 3, true);
  const after = X.report(db); assert.deepStrictEqual(after.manual, []); assert.deepStrictEqual(after.mocUnflagged, []); assert.strictEqual(after.byNote, 3);
  assert.deepStrictEqual(X.report(new DatabaseSync(':memory:')), { excluded: 0, byNote: 0, manual: [], mocUnflagged: [] }, 'a database with no vault_notes yet does not throw');
});

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-excl-')), vault = path.join(base, 'machine-a', 'knowledge'), home = path.join(base, 'home');
  fs.mkdirSync(path.join(vault, '2021'), { recursive: true }); fs.mkdirSync(home);
  const notes = {
    '2021/Ticked.md': '---\nquarry_exclude: true\ntags: [science]\n---\nThis note lists things and should be left out of Muse entirely.',
    '2021/Ticked only.md': '---\nquarry_exclude: true\n---\nA hub note whose only frontmatter is the ticked box and several words of text.',
    '2021/Unticked.md': '---\nquarry_exclude: false\ntags: [history]\n---\nA note with the box present but not ticked, with enough words to count.',
    '2021/Old tag.md': '---\ntags: [muse-exclude, history]\n---\nA note carrying the retired tag spelling, which is now only an ordinary tag.',
    '2021/Plain.md': '---\ntags: [history]\n---\nA perfectly ordinary note with enough words in the body to count.',
    '2021/Science MOC.md': 'A map of content that nobody flagged yet, with enough words to be extracted otherwise.'
  };
  for (const [k, v] of Object.entries(notes)) fs.writeFileSync(path.join(vault, k), v);
  const env = { ...process.env, VAULT_PATH: vault, QUARRY_HOME: home, QUARRY_DB: path.join(home, 'vault.db') };
  const m = spawnSync(process.execPath, ['--no-warnings', MIGRATE, '--run'], { encoding: 'utf8', env }); assert.strictEqual(m.status, 0, m.stdout + m.stderr);
  return { base, vault, home, env, db: path.join(home, 'vault.db') };
}
const idx = (c, mode) => { const r = spawnSync(process.execPath, ['--no-warnings', INDEXER, mode], { encoding: 'utf8', env: c.env }); assert.strictEqual(r.status, 0, r.stdout + r.stderr); return r; };
const q = (c, sql) => { const d = new DatabaseSync(c.db, { readOnly: true }); try { return d.prepare(sql).all().map(r => ({ ...r })); } finally { d.close(); } };
const later = (file, secs) => { const t = new Date(Date.now() + secs * 1000); fs.utimesSync(file, t, t); };

test('the indexer excludes a ticked note, leaves its tags alone, and follows the box when it is unticked', () => {
  const c = setup(); idx(c, '--full');
  const flags = Object.fromEntries(q(c, 'SELECT rel_path p, quarry_exclude q, exclude_source s, has_tags h FROM vault_notes').map(r => [r.p, r]));
  assert.deepStrictEqual([flags['2021/Ticked.md'].q, flags['2021/Ticked.md'].s], [1, 'note']);
  assert.deepStrictEqual([flags['2021/Ticked only.md'].q, flags['2021/Ticked only.md'].s], [1, 'note']);
  assert.strictEqual(flags['2021/Unticked.md'].q, 0, 'a box that is present but false excludes nothing');
  assert.strictEqual(flags['2021/Plain.md'].q, 0); assert.strictEqual(flags['2021/Science MOC.md'].q, 0, 'a name alone never excludes: integrity only warns');
  assert.strictEqual(flags['2021/Old tag.md'].q, 0, 'the retired muse-exclude tag spelling no longer excludes: the note is the only home');
  assert.deepStrictEqual(q(c, "SELECT tag_full t FROM note_tags n JOIN vault_notes v ON v.id = n.note_id WHERE v.rel_path = '2021/Ticked.md'"), [{ t: 'science' }], 'its tags are kept as they are');
  assert.strictEqual(flags['2021/Ticked only.md'].h, 0);
  const rep = X.report(new DatabaseSync(c.db, { readOnly: true })); assert.deepStrictEqual(rep.mocUnflagged, ['2021/Science MOC.md']); assert.strictEqual(rep.byNote, 2);

  // the box is unticked in Obsidian: the file changes, a --diff run notices it by its time, and the note is back
  const f = path.join(c.vault, '2021/Ticked.md'); fs.writeFileSync(f, '---\nquarry_exclude: false\ntags: [science]\n---\nThis note lists things and should be left out of Muse entirely.'); later(f, 5);
  idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Ticked.md'"), [{ q: 0, s: null }]);
  assert.strictEqual(q(c, "SELECT quarry_exclude q FROM vault_notes WHERE rel_path = '2021/Ticked only.md'")[0].q, 1, 'the other ticked note is untouched');
});

test('a hand-set flag survives a re-index of its note until the note carries the property', () => {
  const c = setup(); idx(c, '--full');
  const d = new DatabaseSync(c.db); d.exec("UPDATE vault_notes SET quarry_exclude = 1, exclude_source = 'manual' WHERE rel_path = '2021/Plain.md'"); d.close();
  const f = path.join(c.vault, '2021/Plain.md'); later(f, 5); idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Plain.md'"), [{ q: 1, s: 'manual' }], 'no property, no change');
  fs.writeFileSync(f, '---\nquarry_exclude: true\ntags: [history]\n---\nA perfectly ordinary note with enough words in the body to count.'); later(f, 10); idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Plain.md'"), [{ q: 1, s: 'note' }], 'ticking it hands ownership to the note');
});

test('the nuggetizer never picks an excluded note, and the waiting count agrees with the picker', () => {
  const c = setup(); idx(c, '--full');
  const I = require('../code/lib/ops_internal'), d = new DatabaseSync(c.db, { readOnly: true });
  try { assert.deepStrictEqual(I.waiting(d), { ready: 4, free: 0 }, 'Unticked, Old tag, Plain and Science MOC are waiting; the two ticked notes are not'); } finally { d.close(); }
  assert.strictEqual(I.pendingNotes(c.db), 4); assert.strictEqual(I.candidates({ dbPath: c.db, args: ['--all'], log() {} }), 4);
});
