'use strict';
// Health dots for Admin, taken from the homelab shell's own health files instead of probing again: status.json (a probe every minute) and
// category-health.json (a builder every five minutes), both in a folder the shell serves. A dead checker never shows green: a file older than its
// limit is red (categories) or grey (status), as in the shell. Where the folder does not exist (the Mac), there are simply no shell dots.
const fs = require('fs'), path = require('path');

const WWW = process.env.MUSE_SHELL_WWW || '/srv/homelab/www';
const STATUS_MAX_S = 300, CATEGORY_MAX_S = 1800;   // the shell's own limits
const WANTED = [['Disk', 'Disk'], ['Load and memory', 'Memory'], ['Failed units', 'Failed units'], ['Reboot needed', 'Reboot']];
const LEVEL = { ok: 'ok', warn: 'warn', bad: 'bad', info: 'dim', dim: 'dim' };

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

function shellDots({ www = WWW, now = () => Date.now() / 1000 } = {}) {
  const st = readJson(path.join(www, 'status.json')), cat = readJson(path.join(www, 'category-health.json'));
  if (!st && !cat) return [];
  const dots = [], age = f => Math.round(now() - (f.checked || 0));
  if (st) {
    const a = age(st), v = st.services && st.services.muse;
    dots.push(a > STATUS_MAX_S ? { id: 'shell-port', name: 'Port 3005', level: 'dim', text: 'The shell probe is stale (' + a + ' s old).' }
      : { id: 'shell-port', name: 'Port 3005', level: v === 'up' ? 'ok' : v === 'down' ? 'bad' : 'warn', text: v === 'up' ? 'The shell sees port 3005 accept a connection.' : v === 'down' ? 'The shell cannot connect to port 3005.' : 'The shell has no status for Muse yet.' });
  } else dots.push({ id: 'shell-port', name: 'Port 3005', level: 'dim', text: 'No status from the shell.' });
  if (!cat) return dots;
  if (age(cat) > CATEGORY_MAX_S) return dots.concat({ id: 'shell-health', name: 'Shell health', level: 'bad', text: 'Not refreshed for ' + Math.round(age(cat) / 60) + ' min: the shell\'s health builder has stopped.' });
  const items = (cat.categories || []).flatMap(c => c.items || []);
  for (const [name, label] of WANTED) {
    const it = items.find(x => x.name === name); if (!it) continue;
    dots.push({ id: 'shell-' + label.toLowerCase().replace(/\W+/g, '-'), name: label, level: LEVEL[it.level] || 'dim', text: it.text || it.what || '' });
  }
  return dots;
}

module.exports = { shellDots, STATUS_MAX_S, CATEGORY_MAX_S };
