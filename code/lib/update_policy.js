'use strict';
// The standing policy of an unattended update: what may run without asking, and what becomes a request for the owner. Pure: facts in, a decision out.
// The free chain always runs. Paid work runs only inside this policy; outside it, it waits for an approval (see code/lib/muse_update.js).
// Settings (environment wins over muse.yaml `update:` over the defaults): daily_ceiling_usd (MUSE_UPDATE_DAILY_USD), bulk_limit (MUSE_UPDATE_BULK), settle_minutes (MUSE_UPDATE_SETTLE_MIN), provider (MUSE_UPDATE_PROVIDER: the model provider the paid steps use).
const PROVIDERS = ['gemini', 'claude', 'grok', 'openrouter'];   // the same list the extraction task accepts
const DEFAULTS = { dailyCeilingUsd: 0.25, bulkLimit: 15, settleMinutes: 10, provider: 'gemini' };

function settings({ env = process.env, config = {} } = {}) {
  const c = (config && typeof config.update === 'object' && config.update) || {};
  const num = (envName, key, dflt, { min = 0 } = {}) => {
    const fromEnv = env[envName] !== undefined && env[envName] !== '', raw = fromEnv ? env[envName] : c[key], src = fromEnv ? envName : 'muse.yaml update.' + key;
    if (raw === undefined || raw === null || raw === '') return dflt;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < min) throw new Error(`${src} must be a number of at least ${min}; it is "${raw}".`);
    return v;
  };
  return {
    dailyCeilingUsd: num('MUSE_UPDATE_DAILY_USD', 'daily_ceiling_usd', DEFAULTS.dailyCeilingUsd),
    bulkLimit: num('MUSE_UPDATE_BULK', 'bulk_limit', DEFAULTS.bulkLimit, { min: 1 }),
    settleMinutes: num('MUSE_UPDATE_SETTLE_MIN', 'settle_minutes', DEFAULTS.settleMinutes),
    provider: (() => {
      const fromEnv = env.MUSE_UPDATE_PROVIDER !== undefined && env.MUSE_UPDATE_PROVIDER !== '', raw = fromEnv ? env.MUSE_UPDATE_PROVIDER : c.provider, src = fromEnv ? 'MUSE_UPDATE_PROVIDER' : 'muse.yaml update.provider';
      if (raw === undefined || raw === null || raw === '') return DEFAULTS.provider;
      if (!PROVIDERS.includes(String(raw))) throw new Error(`${src} must be one of ${PROVIDERS.join(', ')}; it is "${raw}".`);
      return String(raw);
    })()
  };
}

// facts: { paused, blockedBy, role, newReady, editedReady, unsettled, estimateUsd, spentTodayUsd }
// returns { state: current|waiting|blocked|needs-you|paused, action: none|wait|run-paid|ask, reasons: [string] }
function decide(f, s) {
  if (f.paused) return { state: 'paused', action: 'none', reasons: ['Automation is paused.'] };
  if (f.blockedBy) return { state: 'blocked', action: 'none', reasons: [f.blockedBy] };
  const work = (f.newReady || 0) + (f.editedReady || 0);
  if (work === 0) return { state: 'current', action: 'none', reasons: f.unsettled ? [`${f.unsettled} note(s) are still being edited; they are looked at once they are quiet for ${s.settleMinutes} minutes.`] : [] };
  if (f.unsettled) return { state: 'waiting', action: 'wait', reasons: [`${f.unsettled} waiting note(s) were edited in the last ${s.settleMinutes} minutes; paid work starts once they are quiet.`] };
  const reasons = [];
  if (f.role !== 'staging') reasons.push('This is a dev machine: the staging machine holds the extracted facts, so paid work is asked for, never run on its own.');
  if (work > s.bulkLimit) reasons.push(`${work} notes changed at once (the limit is ${s.bulkLimit}): a rename sweep or a bulk property change would be paid for again.`);
  if ((f.spentTodayUsd || 0) + (f.estimateUsd || 0) > s.dailyCeilingUsd) reasons.push(`Today's spend $${(f.spentTodayUsd || 0).toFixed(3)} plus this run's estimate $${(f.estimateUsd || 0).toFixed(3)} is over the daily ceiling $${s.dailyCeilingUsd.toFixed(2)}.`);
  return reasons.length ? { state: 'needs-you', action: 'ask', reasons } : { state: 'waiting', action: 'run-paid', reasons: [] };
}

module.exports = { DEFAULTS, settings, decide };
