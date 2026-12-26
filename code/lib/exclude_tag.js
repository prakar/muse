'use strict';
// EXCLUDING A NOTE FROM MUSE: one home. A note says so itself, with the control tag `muse-exclude` (frontmatter `tags: [muse-exclude]`, or `#muse-exclude` on its own line
// where the indexer reads inline tags). The note is the source of truth; vault_notes.quarry_exclude is derived from it, so a rebuilt or seeded database learns the same thing.
//
// The tag is a CONTROL tag, not a vocabulary tag: the indexer consumes it here and never stores it in note_tags, so tag statistics, has_tags, the tagger and the
// tag library never see it.
//
// Who set the flag is recorded in vault_notes.exclude_source ('tag' or 'manual'):
//   tag present        -> excluded, source 'tag'
//   tag removed        -> a flag the TAG set is cleared; a hand-set (manual) flag is left alone
// A manual flag is what Quarry v1 left behind (set by hand in the database). integrity reports each one so it can be given the tag; once none is left, the tag is the only owner.
const CONTROL_TAG = 'muse-exclude';
// A name that says "this is a map of content": reported by integrity when such a note is not excluded. A suggestion, never a silent second rule.
const MOC_NAME_SQL = "rel_path LIKE '% MOC.md'";

const isControl = t => String((t && t.tag_full) || t || '').trim().toLowerCase() === CONTROL_TAG;

// Normalised tags in, { tags: the ones to store, excluded: whether the control tag was present } out.
function split(tags) {
  const list = Array.isArray(tags) ? tags : [];
  return { tags: list.filter(t => !isControl(t)), excluded: list.some(isControl) };
}

// After a note is written: make quarry_exclude agree with its tag. Returns what changed: 'excluded' | 'cleared' | 'unchanged'.
function apply(db, noteId, excluded) {
  const row = db.prepare('SELECT COALESCE(quarry_exclude,0) AS q, exclude_source AS s FROM vault_notes WHERE id = ?').get(noteId);
  if (!row) return 'unchanged';
  if (excluded) {
    if (row.q === 1 && row.s === 'tag') return 'unchanged';
    db.prepare("UPDATE vault_notes SET quarry_exclude = 1, exclude_source = 'tag' WHERE id = ?").run(noteId); return 'excluded';
  }
  if (row.q === 1 && row.s === 'tag') { db.prepare('UPDATE vault_notes SET quarry_exclude = 0, exclude_source = NULL WHERE id = ?').run(noteId); return 'cleared'; }
  return 'unchanged';
}

// For the integrity check and the Admin page. Tolerates a database that has not applied M021 yet.
function report(db) {
  const hasCol = (() => { try { return db.prepare('PRAGMA table_info(vault_notes)').all().some(c => c.name === 'exclude_source'); } catch (e) { return false; } })();
  const one = sql => { try { return db.prepare(sql).get(); } catch (e) { return null; } };
  const all = sql => { try { return db.prepare(sql).all(); } catch (e) { return []; } };
  const excluded = (one('SELECT COUNT(*) AS n FROM vault_notes WHERE COALESCE(quarry_exclude,0) = 1') || {}).n || 0;
  if (!hasCol) return { excluded, byTag: 0, manual: [], mocUntagged: [] };
  return {
    excluded,
    byTag: (one("SELECT COUNT(*) AS n FROM vault_notes WHERE quarry_exclude = 1 AND exclude_source = 'tag'") || {}).n || 0,
    manual: all("SELECT rel_path FROM vault_notes WHERE quarry_exclude = 1 AND COALESCE(exclude_source,'manual') <> 'tag' ORDER BY rel_path").map(r => r.rel_path),
    mocUntagged: all('SELECT rel_path FROM vault_notes WHERE COALESCE(quarry_exclude,0) = 0 AND ' + MOC_NAME_SQL + ' ORDER BY rel_path').map(r => r.rel_path)
  };
}

module.exports = { CONTROL_TAG, MOC_NAME_SQL, isControl, split, apply, report };
