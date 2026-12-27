'use strict';
// The pieces `muse update` needs, built once for every caller: the command line (code/muse_ops.js) and the server (code/lib/muse_server.js, through muse_app.js).
// One place decides the role, the policy settings and how the database is opened, so the button and the command cannot disagree.
const { machineRole } = require('./machine_role'), Pol = require('./update_policy'), U = require('./muse_update');

function updateKit({ jobs, home, dbPath, env = process.env, config = null, log = () => {} }) {
  if (config == null) { try { config = require('./pack').readConfig(); } catch (e) { config = {}; } }
  const role = machineRole({ env, config }), settings = Pol.settings({ env, config });
  const { DatabaseSync } = require('node:sqlite');
  return { U, role, settings, deps: { jobs, home, role, settings, root: require('./note_path').vaultRoot(env, home), openDb: () => new DatabaseSync(dbPath, { readOnly: true }), log } };
}

// What the Admin page and the HTTP API show: the last decision, whether updates are paused, the machine's role, the policy and the open requests.
function updateView(kit) {
  const { U: Up, deps } = kit;
  return { state: Up.readState(deps.home), paused: Up.isPaused(deps.home), role: kit.role, settings: kit.settings, open: Up.approvals(deps.home).list().filter(a => a.status === 'open') };
}
module.exports = { updateKit, updateView };
