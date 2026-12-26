'use strict';
// One home for "where is the vault copy": code/lib/note_path.js (vaultRootInfo). Everything else asks it. This fails when a new file reads VAULT_PATH from the environment
// itself, because that is how the copy ended up decided in four places that agreed only by luck (see CLAUDE.md, "Vault copy").
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const CODE = path.join(__dirname, '..', 'code');
// Files allowed to read env.VAULT_PATH, each with its reason.
const ALLOWED = {
  'lib/note_path.js': 'the resolver itself',
  'lib/ops_jobs.js': 'hands the resolved value to the tasks it spawns',
  'lib/ops_catalogue.js': 'the copy task and the scan read the value the job runner resolved',
  'lib/rel_path_migration.js': 'a hint for the one-time path-key migration',
  'created_repair.js': 'a one-off repair script that takes MUSE_VAULT_ROOT or VAULT_PATH'
};
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.name === 'lab' || e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
test('only the resolver and the listed files read VAULT_PATH from the environment', () => {
  const offenders = [];
  for (const f of walk(CODE)) {
    const rel = path.relative(CODE, f).split(path.sep).join('/');
    const reads = fs.readFileSync(f, 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l) && /\benv\.VAULT_PATH\b|process\.env\[.VAULT_PATH.\]/.test(l));
    if (reads.length && !ALLOWED[rel]) offenders.push(rel + ': ' + reads[0].trim().slice(0, 100));
  }
  assert.deepEqual(offenders, [], 'ask note_path.vaultRootInfo instead of reading VAULT_PATH, or add the file to ALLOWED with a reason');
});
test('every allowed file still exists, so the list cannot rot', () => {
  for (const rel of Object.keys(ALLOWED)) assert.ok(fs.existsSync(path.join(CODE, rel)), rel + ' is listed but gone');
});

test('mise.toml does not set VAULT_PATH (Muse derives it; a second home would drift)', () => {
  const fs = require('fs'), path = require('path');
  const toml = fs.readFileSync(path.join(__dirname, '..', 'mise.toml'), 'utf8');
  assert.doesNotMatch(toml.replace(/^\s*#.*$/gm, ''), /^\s*VAULT_PATH\s*=/m);
});
