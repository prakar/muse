'use strict';
// A note excludes itself from Muse with the control tag muse-exclude. The tag is consumed by the indexer (never stored as a tag), quarry_exclude follows it, a flag set by hand
// is never cleared by the absence of a tag, and integrity names the notes that still depend on a hand-set flag. See code/lib/exclude_tag.js.
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const X = require('../code/lib/exclude_tag');
const INDEXER = path.join(__dirname, '..', 'code', 'indexer.js'), MIGRATE = path.join(__dirname, '..', 'code', 'migrate.js');

test('split: the control tag is recognised in any case and never kept as a tag', () => {
  const t = s => ({ tag_full: s });
  assert.deepStrictEqual(X.split([t('science'), t('muse-exclude')]), { tags: [t('science')], excluded: true });
  assert.strictEqual(X.split([t('Muse-Exclude')]).excluded, true);
  assert.deepStrictEqual(X.split([t('science/physics')]), { tags: [t('science/physics')], excluded: false });
  assert.deepStrictEqual(X.split(undefined), { tags: [], excluded: false });
  assert.strictEqual(X.isControl('muse-exclude-not'), false, 'only the exact tag counts');
});

function mem() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE vault_notes (id INTEGER PRIMARY KEY, rel_path TEXT, quarry_exclude INTEGER DEFAULT 0, exclude_source TEXT);");
  const ins = db.prepare('INSERT INTO vault_notes (id, rel_path, quarry_exclude, exclude_source) VALUES (?,?,?,?)');
  ins.run(1, '2021/Plain.md', 0, null); ins.run(2, '2021/Hand set.md', 1, 'manual'); ins.run(3, '2021/Art MOC.md', 0, null); ins.run(4, '2021/Old v1 flag.md', 1, null);
  return db;
}
const row = (db, id) => db.prepare('SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE id = ?').get(id);

test('apply: the tag excludes, removing it clears only what the tag set, a hand-set flag survives', () => {
  const db = mem();
  assert.strictEqual(X.apply(db, 1, true), 'excluded'); assert.deepStrictEqual({ ...row(db, 1) }, { q: 1, s: 'tag' });
  assert.strictEqual(X.apply(db, 1, true), 'unchanged', 'repeating changes nothing');
  assert.strictEqual(X.apply(db, 1, false), 'cleared'); assert.deepStrictEqual({ ...row(db, 1) }, { q: 0, s: null }, 'tag removed in Obsidian: the note is back');
  assert.strictEqual(X.apply(db, 2, false), 'unchanged'); assert.strictEqual(row(db, 2).q, 1, 'a manual flag is never cleared by a missing tag');
  assert.strictEqual(X.apply(db, 4, false), 'unchanged'); assert.strictEqual(row(db, 4).q, 1, 'neither is a v1 flag that has no source recorded');
  assert.strictEqual(X.apply(db, 2, true), 'excluded'); assert.strictEqual(row(db, 2).s, 'tag', 'tagging a hand-set note hands ownership to the tag');
  assert.strictEqual(X.apply(db, 2, false), 'cleared', 'and from then on removing the tag un-excludes it');
});

test('report: the notes that depend on a hand-set flag, and the MOC-named notes that are not excluded', () => {
  const db = mem(), r = X.report(db);
  assert.deepStrictEqual(r.manual, ['2021/Hand set.md', '2021/Old v1 flag.md']); assert.deepStrictEqual(r.mocUntagged, ['2021/Art MOC.md']);
  assert.strictEqual(r.excluded, 2); assert.strictEqual(r.byTag, 0);
  X.apply(db, 2, true); X.apply(db, 4, true); X.apply(db, 3, true);
  const after = X.report(db); assert.deepStrictEqual(after.manual, []); assert.deepStrictEqual(after.mocUntagged, []); assert.strictEqual(after.byTag, 3);
  assert.deepStrictEqual(X.report(new DatabaseSync(':memory:')), { excluded: 0, byTag: 0, manual: [], mocUntagged: [] }, 'a database with no vault_notes yet does not throw');
});

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-excl-')), vault = path.join(base, 'machine-a', 'knowledge'), home = path.join(base, 'home');
  fs.mkdirSync(path.join(vault, '2021'), { recursive: true }); fs.mkdirSync(home);
  const notes = {
    '2021/Tagged in frontmatter.md': '---\ntags: [muse-exclude, science]\n---\nThis note lists things and should be left out of Muse entirely.',
    '2021/Inline.md': '#muse-exclude\n\nA hub note with the control tag on its own line and several words of text.',
    '2021/Plain.md': '---\ntags: [history]\n---\nA perfectly ordinary note with enough words in the body to count.',
    '2021/Science MOC.md': 'A map of content that nobody tagged yet, with enough words to be extracted otherwise.'
  };
  for (const [k, v] of Object.entries(notes)) fs.writeFileSync(path.join(vault, k), v);
  const env = { ...process.env, VAULT_PATH: vault, QUARRY_HOME: home, QUARRY_DB: path.join(home, 'vault.db') };
  const m = spawnSync(process.execPath, ['--no-warnings', MIGRATE, '--run'], { encoding: 'utf8', env }); assert.strictEqual(m.status, 0, m.stdout + m.stderr);
  return { base, vault, home, env, db: path.join(home, 'vault.db') };
}
const idx = (c, mode) => { const r = spawnSync(process.execPath, ['--no-warnings', INDEXER, mode], { encoding: 'utf8', env: c.env }); assert.strictEqual(r.status, 0, r.stdout + r.stderr); return r; };
const q = (c, sql) => { const d = new DatabaseSync(c.db, { readOnly: true }); try { return d.prepare(sql).all().map(r => ({ ...r })); } finally { d.close(); } };
const later = (file, secs) => { const t = new Date(Date.now() + secs * 1000); fs.utimesSync(file, t, t); };

test('the indexer excludes a tagged note (frontmatter or inline), keeps the tag out of note_tags, and follows the tag when it is removed', () => {
  const c = setup(); idx(c, '--full');
  const flags = Object.fromEntries(q(c, 'SELECT rel_path p, quarry_exclude q, exclude_source s, has_tags h FROM vault_notes').map(r => [r.p, r]));
  assert.deepStrictEqual([flags['2021/Tagged in frontmatter.md'].q, flags['2021/Tagged in frontmatter.md'].s], [1, 'tag']);
  assert.deepStrictEqual([flags['2021/Inline.md'].q, flags['2021/Inline.md'].s], [1, 'tag'], 'the inline form works where the indexer reads inline tags');
  assert.strictEqual(flags['2021/Plain.md'].q, 0); assert.strictEqual(flags['2021/Science MOC.md'].q, 0, 'a name alone never excludes: integrity only warns');
  assert.deepStrictEqual(q(c, "SELECT 1 FROM note_tags WHERE tag_full LIKE '%exclude%'"), [], 'the control tag is never stored as a tag');
  assert.deepStrictEqual(q(c, "SELECT tag_full t FROM note_tags n JOIN vault_notes v ON v.id = n.note_id WHERE v.rel_path = '2021/Tagged in frontmatter.md'"), [{ t: 'science' }], 'its other tags are kept');
  assert.strictEqual(flags['2021/Inline.md'].h, 0, 'a note whose only tag is the control tag has no tags');
  const rep = X.report(new DatabaseSync(c.db, { readOnly: true })); assert.deepStrictEqual(rep.mocUntagged, ['2021/Science MOC.md']); assert.strictEqual(rep.byTag, 2);

  // the tag comes off in Obsidian: the file changes, a --diff run notices it by its time, and the note is back
  const f = path.join(c.vault, '2021/Tagged in frontmatter.md'); fs.writeFileSync(f, '---\ntags: [science]\n---\nThis note lists things and should be left out of Muse entirely.'); later(f, 5);
  idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Tagged in frontmatter.md'"), [{ q: 0, s: null }]);
  assert.strictEqual(q(c, "SELECT quarry_exclude q FROM vault_notes WHERE rel_path = '2021/Inline.md'")[0].q, 1, 'the other tagged note is untouched');
});

test('a hand-set flag survives a re-index of its note until the note carries the tag', () => {
  const c = setup(); idx(c, '--full');
  const d = new DatabaseSync(c.db); d.exec("UPDATE vault_notes SET quarry_exclude = 1, exclude_source = 'manual' WHERE rel_path = '2021/Plain.md'"); d.close();
  const f = path.join(c.vault, '2021/Plain.md'); later(f, 5); idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Plain.md'"), [{ q: 1, s: 'manual' }], 'no tag, no change');
  fs.writeFileSync(f, '---\ntags: [history, muse-exclude]\n---\nA perfectly ordinary note with enough words in the body to count.'); later(f, 10); idx(c, '--diff');
  assert.deepStrictEqual(q(c, "SELECT quarry_exclude q, exclude_source s FROM vault_notes WHERE rel_path = '2021/Plain.md'"), [{ q: 1, s: 'tag' }], 'tagging it hands ownership to the tag');
});

test('the nuggetizer never picks an excluded note, and the waiting count agrees with the picker', () => {
  const c = setup(); idx(c, '--full');
  const I = require('../code/lib/ops_internal'), d = new DatabaseSync(c.db, { readOnly: true });
  try { assert.deepStrictEqual(I.waiting(d), { ready: 2, free: 0 }, 'Plain and Science MOC are waiting; the two tagged notes are not'); } finally { d.close(); }
  assert.strictEqual(I.pendingNotes(c.db), 2); assert.strictEqual(I.candidates({ dbPath: c.db, args: ['--all'], log() {} }), 2);
});
