'use strict';
// EXCLUDING A NOTE FROM MUSE: one home. A note says so itself, with the frontmatter property `quarry_exclude: true` (the checkbox Obsidian shows for a true/false property).
// The note is the source of truth; vault_notes.quarry_exclude is derived from it, so a rebuilt, seeded or copied database learns the same thing.
//
// Who set the flag is recorded in vault_notes.exclude_source ('note' or 'manual'):
//   property ticked    -> excluded, source 'note'
//   property removed   -> a flag the NOTE set is cleared; a hand-set (manual) flag is left alone
// A manual flag is what Quarry v1 left behind (set by hand in the database). integrity reports each one so the note can be given the property; once none is left, the note is the only owner.
const PROPERTY = 'quarry_exclude';
// A name that says "this is a map of content": reported by integrity when such a note is not excluded. A suggestion, never a silent second rule.
const MOC_NAME_SQL = "rel_path LIKE '% MOC.md'";

// The indexer lowercases frontmatter keys and keeps values as text; Obsidian writes a ticked box as `true`.
function fromFrontmatter(fm) {
  if (!fm || fm[PROPERTY] == null) return false;
  const v = String(fm[PROPERTY]).trim().replace(/^["']|["']$/g, '').toLowerCase();
  return v === 'true' || v === 'yes' || v === '1';
}

// After a note is written: make quarry_exclude agree with its property. Returns what changed: 'excluded' | 'cleared' | 'unchanged'.
function apply(db, noteId, excluded) {
  const row = db.prepare('SELECT COALESCE(quarry_exclude,0) AS q, exclude_source AS s FROM vault_notes WHERE id = ?').get(noteId);
  if (!row) return 'unchanged';
  if (excluded) {
    if (row.q === 1 && row.s === 'note') return 'unchanged';
    db.prepare("UPDATE vault_notes SET quarry_exclude = 1, exclude_source = 'note' WHERE id = ?").run(noteId); return 'excluded';
  }
  if (row.q === 1 && row.s === 'note') { db.prepare('UPDATE vault_notes SET quarry_exclude = 0, exclude_source = NULL WHERE id = ?').run(noteId); return 'cleared'; }
  return 'unchanged';
}

// For the integrity check and the Admin page. Tolerates a database that has not applied M021 yet.
function report(db) {
  const hasCol = (() => { try { return db.prepare('PRAGMA table_info(vault_notes)').all().some(c => c.name === 'exclude_source'); } catch (e) { return false; } })();
  const one = sql => { try { return db.prepare(sql).get(); } catch (e) { return null; } };
  const all = sql => { try { return db.prepare(sql).all(); } catch (e) { return []; } };
  const excluded = (one('SELECT COUNT(*) AS n FROM vault_notes WHERE COALESCE(quarry_exclude,0) = 1') || {}).n || 0;
  if (!hasCol) return { excluded, byNote: 0, manual: [], mocUnflagged: [] };
  return {
    excluded,
    byNote: (one("SELECT COUNT(*) AS n FROM vault_notes WHERE quarry_exclude = 1 AND exclude_source = 'note'") || {}).n || 0,
    manual: all("SELECT rel_path FROM vault_notes WHERE quarry_exclude = 1 AND COALESCE(exclude_source,'manual') <> 'note' ORDER BY rel_path").map(r => r.rel_path),
    mocUnflagged: all('SELECT rel_path FROM vault_notes WHERE COALESCE(quarry_exclude,0) = 0 AND ' + MOC_NAME_SQL + ' ORDER BY rel_path').map(r => r.rel_path)
  };
}

module.exports = { PROPERTY, MOC_NAME_SQL, fromFrontmatter, apply, report };
