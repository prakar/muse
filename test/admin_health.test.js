'use strict';
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { pathToFileURL } = require('url');
const D = require('./helpers/mini_dom');
const imp = f => import(pathToFileURL(path.join(__dirname, '..', 'code', 'muse_ui', 'js', f)).href);
const text = n => (n.textContent || '').replace(/\s+/g, ' ');

test('integrity box: asks again on its own, shows a new finding, keeps the last answer when Muse cannot be reached, and stops when the page is gone', async () => {
  D.install(); const { integrityBox } = await imp('views/admin_health.mjs');
  const timers = []; const setTimer = (f, ms) => { timers.push([f, ms]); return timers.length; };
  const answers = [{ state: 'warn', level: 'warn', findings: [{ level: 'warn', msg: 'Two notes are stale.' }], checkedAt: new Date().toISOString() }, null, { state: 'ok', level: 'ok', findings: [], checkedAt: new Date().toISOString() }];
  let calls = 0; const ping = async () => { const a = answers[calls++]; if (!a) throw new Error('down'); return a; };
  const b = integrityBox({ first: { degraded: false, level: 'ok', state: 'ok', findings: [], checkedAt: new Date().toISOString() }, ping, every: 600000, setTimer, clearTimer: () => {} });
  assert.strictEqual(text(b.node), '', 'a healthy database shows nothing'); assert.strictEqual(timers[0][1], 600000, 'the first ask is ten minutes away');
  await timers.shift()[0](); assert.ok(/Two notes are stale/.test(text(b.node)) && /Checked just now/.test(text(b.node)), 'a new finding appears without a reload');
  await timers.shift()[0](); assert.ok(/Two notes are stale/.test(text(b.node)) && /could not reach Muse/.test(text(b.node)), 'an unreachable server keeps the last answer and says so');
  await timers.shift()[0](); assert.strictEqual(text(b.node), '', 'a fixed finding goes away');
  b.node.isConnected = false; const n = timers.length; await timers.shift()[0](); assert.strictEqual(calls, 3, 'nothing is asked once the page has gone'); assert.strictEqual(timers.length, n - 1);
});

test('integrity box: repair mode stays until restart even after the database is fixed', async () => {
  D.install(); const { integrityBox } = await imp('views/admin_health.mjs');
  const b = integrityBox({ first: { degraded: true, level: 'fatal', state: 'fatal', findings: [{ level: 'fatal', msg: 'Missing tables: x.', fix: 'Create or update the database.' }] }, ping: async () => ({ state: 'ok', level: 'ok', findings: [], checkedAt: new Date().toISOString() }), setTimer: () => 1, clearTimer: () => {} });
  assert.ok(/repair mode/.test(text(b.node)) && /Missing tables/.test(text(b.node)));
  await b.tick(); assert.ok(/now matches this code/.test(text(b.node)) && /muse restart/.test(text(b.node)));
});
