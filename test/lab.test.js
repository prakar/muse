'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const D = require('../code/lab/data');

test('data adapter loads burrs by version from an in-memory db', () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE burrs (id INTEGER PRIMARY KEY, note_id INT, claim TEXT, quote TEXT, kind TEXT, hooks_json TEXT, prompt_version TEXT)");
  db.prepare('INSERT INTO burrs VALUES (?,?,?,?,?,?,?)').run(1, 10, 'c1', 'q', 'fact', '[{"type":"time"}]', 'nug-v6');
  db.prepare('INSERT INTO burrs VALUES (?,?,?,?,?,?,?)').run(2, 10, 'c2', 'q', 'fact', 'bad json', 'nug-v5');
  assert.strictEqual(D.loadBurrs(db, 'nug-v6').length, 1);
  assert.strictEqual(D.loadBurrs(db, 'nug-v5')[0].hooks.length, 0);
  assert.deepStrictEqual(D.loadDupes(db), []);
});


const { isBoilerplate } = require('../code/lab/boiler');
test('boiler: header/meta claims are dropped, real facts kept', () => {
  assert.ok(isBoilerplate('ASIASWEEP occurred in 2013.')); assert.ok(isBoilerplate('ASIASWEEP 2013 is a quiz item.')); assert.ok(isBoilerplate(''));
  assert.ok(!isBoilerplate('Roman emperor Vespasian slapped a tariff on India in 69 AD.')); assert.ok(!isBoilerplate('Kerosene burnt cleaner and brighter than firewood.'));
});
