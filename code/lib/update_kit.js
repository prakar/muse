'use strict';
// The pieces `muse update` needs, built once for every caller: the command line (code/muse_ops.js) and the server (code/lib/muse_server.js, through muse_app.js).
// One place decides the role, the policy settings and how the database is opened, so the button and the command cannot disagree.
const { machineRole } = require('./machine_role'), Pol = require('./update_policy'), U = require('./muse_update');

function updateKit({ jobs, home, dbPath, env = process.env, config = null, log = () => {} }) {
  if (config == null) { try { config = require('./pack').readConfig(); } catch (e) { config = {}; } }
  const role = machineRole({ env, config }), settings = Pol.settings({ env, config });
  const { DatabaseSync } = require('node:sqlite');
  return { U, role, settings, deps: { jobs, home, role, settings, root: require('./note_path').vaultRoot(env, home), openDb: () => new DatabaseSync(dbPath, { readOnly: true }), editedAt: role.role === 'staging' ? gitEditedAt(env) : null, log } };
}

// On the staging machine a note's file time is when git fetched it (minutes before the check), so "when was it last edited" would always look like "just now".
// The commit that last changed the note is the honest answer: the Obsidian git plugin commits after the owner stops typing. Null when git cannot say.
function gitEditedAt(env) {
  let src; try { src = require('./note_path').realVault(env); } catch (e) { return null; }
  const cp = require('node:child_process');
  return rel => { try { const out = cp.execFileSync('git', ['-C', src, 'log', '-1', '--format=%ct', '--', rel], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return out ? Number(out) * 1000 : null; } catch (e) { return null; } };
}

// What the Admin page and the HTTP API show: the last decision, whether updates are paused, the machine's role, the policy and the open requests.
function updateView(kit) {
  const { U: Up, deps } = kit;
  let list = null; if (deps.openDb && deps.root) { let db; try { db = deps.openDb(); list = Up.waiting({ db, root: deps.root, editedAt: deps.editedAt }); } catch (e) { list = null; } finally { if (db) db.close(); } }
  return { state: Up.readState(deps.home), paused: Up.isPaused(deps.home), role: kit.role, settings: kit.settings, open: Up.approvals(deps.home).list().filter(a => a.status === 'open'), waiting: list };
}
module.exports = { updateKit, updateView };
