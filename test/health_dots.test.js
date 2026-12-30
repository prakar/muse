'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), { pathToFileURL } = require('url');
const D = require('./helpers/mini_dom');
const { shellDots } = require('../code/lib/health_dots');
const imp = f => import(pathToFileURL(path.join(__dirname, '..', 'code', 'muse_ui', 'js', f)).href);
const text = n => (n.textContent || '').replace(/\s+/g, ' ');
const www = (st, cat) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'www-')); if (st) fs.writeFileSync(path.join(d, 'status.json'), JSON.stringify(st)); if (cat) fs.writeFileSync(path.join(d, 'category-health.json'), JSON.stringify(cat)); return d; };

test('shell dots: read the shell files with the shell\'s own stale rules; nothing where there is no shell', () => {
  const now = () => 10000, items = [{ name: 'Disk', level: 'warn', text: '84% used' }, { name: 'Load and memory', level: 'info', text: 'fine' }, { name: 'Failed units', level: 'ok', text: 'none' }, { name: 'Other', level: 'bad', text: 'x' }];
  const fresh = shellDots({ www: www({ checked: 9950, services: { muse: 'up' } }, { checked: 9000, categories: [{ items }] }), now });
  assert.deepStrictEqual(fresh.map(d => d.name + ':' + d.level), ['Port 3005:ok', 'Disk:warn', 'Memory:dim', 'Failed units:ok']);
  assert.strictEqual(shellDots({ www: www({ checked: 9000, services: { muse: 'up' } }, null), now })[0].level, 'dim', 'a status over 300 s old is grey, never green');
  assert.strictEqual(shellDots({ www: www({ checked: 9950, services: { muse: 'down' } }, { checked: 7000, categories: [] }), now }).at(-1).level, 'bad', 'a category file over 30 minutes old is red');
  assert.deepStrictEqual(shellDots({ www: path.join(os.tmpdir(), 'no-such-www'), now }), [], 'no shell, no dots');
});

test('health row: Muse is amber after one missed check and red after two, and recovers; colour always has a word', async () => {
  D.install(); const { healthRow } = await imp('views/admin_health.mjs'); const timers = []; let fail = false;
  const h = healthRow({ ping: async () => { if (fail) throw new Error('x'); return { checked: 1, dots: [{ id: 'd', name: 'Disk', level: 'warn', text: '84% used' }] }; }, setTimer: f => timers.push(f) });
  assert.ok(/Muse ok/.test(text(h.node)));
  await timers.shift()(); assert.ok(/Muse ok/.test(text(h.node)) && /Disk check/.test(text(h.node)));
  fail = true; await timers.shift()(); assert.ok(/Muse check/.test(text(h.node)) && !/Disk/.test(text(h.node)), 'one miss: amber, other dots hidden');
  await timers.shift()(); assert.ok(/Muse down/.test(text(h.node)));
  fail = false; await timers.shift()(); assert.ok(/Muse ok/.test(text(h.node)) && /Disk check/.test(text(h.node)));
});
