#!/usr/bin/env node
'use strict';
// File inventory check. Every file in the project is claimed by exactly one class (inventory.json), and code must be reachable from an entry point.
//   node code/inventory.js                 summary by class, then problems
//   node code/inventory.js --check         exit 1 on any error (unclaimed, claimed twice, claimed live but unreachable, lab entry without date or expired)
//   node code/inventory.js --why FILE      the class, who uses the file, and whether it is an entry point
//   node code/inventory.js --list CLASS    the files of one class, with their reach (live | test-only | none)
//   node code/inventory.js --unreached     every code file nothing starts: the pruning list
//   node code/inventory.js --trim          list what can go (dry run): unreached code, expired lab files, orphaned tests, and runtime files past their policy
//   node code/inventory.js --trim --go --expect N   delete it; N must equal the count the dry run showed. --only source | runtime narrows it.
//   node code/inventory.js --code-only     leave out the check of git-ignored runtime files (the test does this: a stray file on a deploy machine must not stop it)
//   node code/inventory.js --root DIR --manifest FILE     another project
const fs = require('fs'), path = require('path'), I = require('./lib/inventory');
const argv = process.argv.slice(2), has = (k) => argv.includes('--' + k), arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

function run(opts) {
  const root = path.resolve(opts.root || path.join(__dirname, '..')), mf = opts.manifest || path.join(root, 'inventory.json');
  if (!fs.existsSync(mf)) throw new Error('No manifest at ' + mf + '. See code/lib/inventory.js for the format.');
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8')), rep = I.build(root, manifest, opts);
  const rt = opts.codeOnly ? { errors: [], candidates: [] } : I.runtime(root, manifest, opts);
  return { root, manifest, rep, rt, candidates: I.sourceCandidates(rep).concat(rt.candidates) };
}
module.exports = { run };

if (require.main === module) {
  let r; try { r = run({ root: arg('root'), manifest: arg('manifest'), codeOnly: has('code-only') }); } catch (e) { console.error(e.message); process.exit(2); }
  const rep = r.rep, pad = (s, n) => String(s).padEnd(n), line = (x) => '  ' + pad(x.kind, 18) + (x.file ? pad(x.file, 46) : '') + x.msg;
  const errors = rep.errors.concat(r.rt.errors);
  if (arg('why')) console.log(I.why(rep, arg('why')));
  else if (arg('list')) rep.files.filter((f) => (rep.claim.get(f) || {}).class === arg('list')).forEach((f) => console.log(pad(rep.reach.get(f), 10) + f));
  else if (has('unreached')) rep.files.filter((f) => /\.(m?js|cjs|html|css)$/.test(f) && rep.reach.get(f) !== 'live' && (rep.claim.get(f) || {}).class !== 'test').forEach((f) => console.log(pad(rep.reach.get(f), 10) + pad((rep.claim.get(f) || { class: '(unclaimed)' }).class, 10) + f));
  else if (has('trim')) {
    const only = arg('only'), list = r.candidates.filter((c) => !only || c.bin === only);
    if (only && !['source', 'runtime'].includes(only)) { console.error('--only takes source or runtime'); process.exit(2); }
    if (r.rt.errors.length) { console.log('Not listed, no rule names them (add a rule to inventory.json):'); r.rt.errors.forEach((x) => console.log(line(x))); console.log(''); }
    if (!list.length) console.log('Nothing to trim.');
    else try { I.apply(r.root, list, { go: has('go'), expect: arg('expect') === undefined ? undefined : parseInt(arg('expect'), 10) }); } catch (e) { console.error(e.message); process.exit(1); }
    if (has('go') && list.length) { const again = run({ root: arg('root'), manifest: arg('manifest'), codeOnly: true }).rep; console.log(again.errors.length ? 'Audit after the trim: ' + again.errors.length + ' error(s). Run muse audit.' : 'Audit after the trim: clean. Now run muse check.'); }
  } else {
    console.log(pad('class', 12) + pad('files', 7) + pad('live', 7) + pad('test-only', 11) + 'none');
    I.summary(rep).forEach(([c, x]) => console.log(pad(c, 12) + pad(x.files, 7) + pad(x.live, 7) + pad(x.testOnly, 11) + x.none));
    console.log(rep.files.length + ' files, ' + rep.entries.length + ' entry points from package.json and the manifest.' + (has('code-only') ? '' : ' Runtime files checked: ' + r.rt.rules.reduce((a, x) => a + x.members.length, 0) + '.'));
    if (errors.length) { console.log('\nErrors (' + errors.length + '):'); errors.forEach((x) => console.log(line(x))); }
    if (rep.warnings.length) { console.log('\nWarnings (' + rep.warnings.length + '):'); rep.warnings.forEach((x) => console.log(line(x))); }
    if (r.candidates.length) console.log('\n' + r.candidates.length + ' file(s) could be trimmed: run muse trim to see them.');
    if (!errors.length) console.log('\nEvery file is claimed once, and every live file is reached.');
    if (has('check') && errors.length) process.exit(1);
  }
}
