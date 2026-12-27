'use strict';
// WHICH KIND OF MACHINE THIS IS. One setting, two values:
//   dev      (the default) a machine where Obsidian runs and keeps the vault in step. Muse never fetches the vault here.
//   staging  a machine with no Obsidian (the homelab): Muse fetches the real vault from its git remote before it copies it in, and warns before a paid run.
// MUSE_ROLE (environment) wins, then `role:` in muse.yaml, then dev. An unknown value is an error, not a guess: a typo must not silently turn fetching off or on.
const ROLES = ['dev', 'staging'];

function config() { try { return require('./pack').readConfig() || {}; } catch (e) { return {}; } }   // an unreadable muse.yaml is reported by Muse's own start-up, not here

function machineRole({ env = process.env, config: cfg = null } = {}) {
  let raw = null, source = 'default';
  if (env && env.MUSE_ROLE) { raw = env.MUSE_ROLE; source = 'MUSE_ROLE'; }
  else { const c = cfg || config(); if (c && c.role) { raw = c.role; source = 'muse.yaml'; } }
  const role = raw == null ? 'dev' : String(raw).trim().toLowerCase();
  if (!ROLES.includes(role)) throw new Error(`The machine role must be "dev" or "staging"; it is "${raw}" (from ${source}).`);
  return { role, source };
}

module.exports = { ROLES, machineRole };
