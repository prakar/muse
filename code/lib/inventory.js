'use strict';
// File inventory: every file in a project is claimed by exactly one class, and code is checked for being reachable from a way of starting the app.
// Generic on purpose: no dependency on the rest of this project. A project supplies a manifest (inventory.json); this module does the work.
//
//   build(root, manifest) -> { files, claims, errors, warnings, reach, edges, entries }
//
// Manifest: {
//   entrypoints: [{ path, why }]            besides the ones read from package.json (scripts, main, bin). Paths or globs.
//   scanJson:    [glob]                     JSON files whose string values name other files (a pack file, say). Other JSON is data, never scanned.
//   classes:     [{ class, globs, not?, why?, expires?, reach? }]   a file must match exactly one rule. 'lab' rules need why and a future expires date.
// }
// Classes that must be reachable from an entry point (reach: true by default): live, tool. Only files of kinds the scanner can follow are checked
// (js, mjs, cjs, html, css). The rest are claimed, not traced. A test file is a root of its own; code that only tests reach is 'test-only'.
//
// What the scanner sees: require() / import / dynamic import() with a literal relative path; string literals that name a file (resolved from the file's folder
// upwards, then by path suffix, then by file name when that is unambiguous); src / href in html; @import / url() in css. A path built at run time
// is invisible, so keep file names literal. That is the one rule the whole approach rests on.
const fs = require('fs'), path = require('path'), cp = require('child_process');

const P = path.posix;
const CODE_KIND = /\.(m?js|cjs|html|css)$/;
const NAME_LIT = /\.(m?js|cjs|json|html|css|sql|py|sh|svg|png|ico|md|csv|txt|ya?ml)$/i;
const RESOLVE_EXT = ['', '.js', '.mjs', '.cjs', '.json', '/index.js', '/index.mjs'];
const MAX_NAME_MATCHES = 4;

function glob(g) {
  const s = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*');
  return new RegExp('^' + s + '$');
}
const matcher = (globs) => { const rs = (globs || []).map(glob); return (f) => rs.some((r) => r.test(f)); };

// Files git would show: tracked, plus new and not ignored (unless trackedOnly); minus ones deleted from disk but not yet from the index.
function listFiles(root, trackedOnly) {
  let out;
  try { out = cp.execFileSync('git', ['ls-files', '-z', '--cached'].concat(trackedOnly ? [] : ['--others', '--exclude-standard']), { cwd: root, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); }
  catch (e) { throw new Error('inventory needs a git checkout at ' + root + ' (git ls-files failed)'); }
  return [...new Set(out.split('\0').filter(Boolean))].filter((f) => fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).isFile()).sort();
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function resolveRelative(from, spec, set) {
  const base = P.normalize(P.join(P.dirname(from), spec));
  for (const e of RESOLVE_EXT) if (set.has(base + e) && base + e !== from) return base + e;
  return null;
}

// A string literal that names a file: from the file's folder upwards, then by path suffix, then by bare name; ambiguous names are dropped.
function resolveName(from, lit, set, byBase) {
  if (lit.length > 160 || /\s/.test(lit) || !NAME_LIT.test(lit) || /^[a-z]+:/i.test(lit)) return [];
  let d = P.dirname(from);
  for (;;) { const c = P.normalize(P.join(d, lit)); if (set.has(c) && c !== from) return [c]; if (d === '.' || d === '') break; d = P.dirname(d); }
  const clean = lit.replace(/^(\.\.?\/)+/, '');
  const hits = clean.includes('/') ? [...set].filter((f) => f.endsWith('/' + clean)) : (byBase.get(clean) || []);
  return hits.length && hits.length <= MAX_NAME_MATCHES ? hits.filter((h) => h !== from) : [];
}

function jsEdges(from, src, set, byBase) {
  const s = stripComments(src), edges = new Map(), add = (to, how) => { if (to && !edges.has(to)) edges.set(to, how); };
  for (const re of [/\brequire\(\s*(['"`])([^'"`\n]+)\1\s*\)/g, /\bfrom\s*(['"])([^'"\n]+)\1/g, /\bimport\s*(['"])([^'"\n]+)\1/g, /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g])
    for (const m of s.matchAll(re)) if (/^\.\.?\//.test(m[2])) add(resolveRelative(from, m[2], set), 'import');
  for (const m of s.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) for (const t of resolveName(from, m[2], set, byBase)) add(t, 'name');
  return edges;
}
function htmlEdges(from, src, set) {
  const edges = new Map();
  for (const m of src.matchAll(/\b(?:src|href)\s*=\s*(['"])([^'"#?]+)[^'"]*\1/g)) {
    const t = m[2].replace(/^\//, ''), r = resolveRelative(from, t, set) || (set.has(t) ? t : null);
    if (r) edges.set(r, 'html');
  }
  return edges;
}
function cssEdges(from, src, set) {
  const edges = new Map();
  for (const m of src.matchAll(/@import\s+(?:url\()?\s*(['"]?)([^'")\s;]+)\1/g)) { const r = resolveRelative(from, m[2], set); if (r) edges.set(r, 'css'); }
  for (const m of src.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) { if (/^(data:|https?:)/.test(m[2])) continue; const r = resolveRelative(from, m[2].replace(/[?#].*$/, ''), set); if (r) edges.set(r, 'css'); }
  return edges;
}
function jsonEdges(from, src, set, byBase) {
  const edges = new Map(); let j; try { j = JSON.parse(src); } catch (e) { return edges; }
  (function walk(v) { if (typeof v === 'string') { const r = resolveRelative(from, v, set) || (set.has(v) ? v : null); (r ? [r] : resolveName(from, v, set, byBase)).forEach((t) => edges.set(t, 'json')); } else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(j);
  return edges;
}

function packageEntries(root, set, fileMatch) {
  const out = []; let pkg; try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (e) { return out; }
  const push = (p, why) => { const n = P.normalize(p.replace(/^\.\//, '')); if (set.has(n)) out.push({ path: n, why }); else if (n.includes('*')) [...set].filter(matcher([n])).forEach((f) => out.push({ path: f, why })); };
  for (const [name, cmd] of Object.entries(pkg.scripts || {}))
    for (const m of String(cmd).matchAll(/(?:^|[\s=;&|])((?:\.{0,2}\/)?[\w./*@-]+\.(?:m?js|cjs|sh|py))(?=\s|$|[;&|])/g)) push(m[1], 'npm run ' + name);
  if (typeof pkg.main === 'string') push(pkg.main, 'package main');
  for (const b of typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin || {})) push(b, 'package bin');
  return out.filter((e) => !fileMatch(e.path));
}

function build(root, manifest, opts) {
  opts = opts || {}; const now = opts.now || new Date(), files = opts.files || listFiles(root, opts.trackedOnly), set = new Set(files);
  const byBase = new Map(); files.forEach((f) => { const b = P.basename(f); (byBase.get(b) || byBase.set(b, []).get(b)).push(f); });
  const errors = [], warnings = [], rules = (manifest.classes || []).map((r, i) => ({ ...r, i, inc: matcher(r.globs), exc: matcher(r.not), hits: 0 }));

  // 1. claims: exactly one class per file
  const claim = new Map();
  for (const f of files) {
    const hit = rules.filter((r) => r.inc(f) && !r.exc(f));
    if (!hit.length) { errors.push({ kind: 'unclaimed', file: f, msg: 'no class claims this file' }); continue; }
    if (hit.length > 1) { errors.push({ kind: 'claimed-twice', file: f, msg: 'claimed by ' + hit.map((r) => r.class + ' #' + r.i).join(' and ') }); continue; }
    hit[0].hits++; claim.set(f, hit[0]);
  }
  rules.forEach((r) => {
    if (!r.hits) warnings.push({ kind: 'dead-rule', file: '', msg: 'rule #' + r.i + ' (' + r.class + ': ' + (r.globs || []).join(', ') + ') matches no file' });
    if (r.class === 'lab') {
      if (!r.why || !r.expires) errors.push({ kind: 'lab-undated', file: '', msg: 'lab rule #' + r.i + ' needs why and expires' });
      else if (new Date(r.expires + 'T23:59:59Z') < now) errors.push({ kind: 'lab-expired', file: '', msg: 'lab rule #' + r.i + ' expired ' + r.expires + ' (' + r.why + '): promote or delete it' });
    }
  });
  const classOf = (f) => (claim.get(f) || {}).class, isTest = (f) => classOf(f) === 'test';

  // 2. edges
  const scanJson = matcher(manifest.scanJson), edges = new Map(), rev = new Map();
  for (const f of files) {
    let src; try { src = fs.readFileSync(path.join(root, f), 'utf8'); } catch (e) { continue; }
    let e = null;
    if (/\.(m?js|cjs)$/.test(f)) e = jsEdges(f, src, set, byBase); else if (/\.html$/.test(f)) e = htmlEdges(f, src, set);
    else if (/\.css$/.test(f)) e = cssEdges(f, src, set); else if (/\.json$/.test(f) && scanJson(f)) e = jsonEdges(f, src, set, byBase);
    if (!e || !e.size) continue; edges.set(f, e);
    for (const [to, how] of e) (rev.get(to) || rev.set(to, []).get(to)).push({ from: f, how });
  }

  // 3. reachability, from the app's entry points and, separately, from the tests
  const entries = [...packageEntries(root, set, isTest)];
  for (const e of manifest.entrypoints || []) { const g = matcher([e.path]), m = files.filter(g); if (!m.length) warnings.push({ kind: 'dead-entry', file: e.path, msg: 'entry point matches no file' }); m.forEach((f) => entries.push({ path: f, why: e.why || 'manifest' })); }
  const walk = (roots, stopAtTests) => { const seen = new Map(); const q = roots.map((r) => (seen.set(r, null), r));
    while (q.length) { const f = q.shift(); for (const [to] of edges.get(f) || []) if (!seen.has(to) && !(stopAtTests && isTest(to))) { seen.set(to, f); q.push(to); } } return seen; };
  const appReach = walk([...new Set(entries.map((e) => e.path))], true), testReach = walk(files.filter((f) => isTest(f) && /\.(m?js|cjs)$/.test(f)), false);

  const reach = new Map();
  for (const f of files) reach.set(f, appReach.has(f) ? 'live' : testReach.has(f) && !isTest(f) ? 'test-only' : 'none');
  for (const f of files) {
    const r = claim.get(f); if (!r) continue; const must = r.reach !== undefined ? r.reach : (r.class === 'live' || r.class === 'tool');
    if (must && CODE_KIND.test(f) && reach.get(f) !== 'live') errors.push({ kind: 'unreachable', file: f, msg: 'claimed ' + r.class + ' but ' + (reach.get(f) === 'test-only' ? 'only tests reach it' : 'nothing reaches it') });
    if (r.class === 'lab' && reach.get(f) === 'live') warnings.push({ kind: 'lab-in-use', file: f, msg: 'claimed lab but live code uses it: reclassify as tool or live' });
  }
  return { root, now, files, claim, errors, warnings, reach, edges, rev, entries, rules, appReach };
}

function summary(rep) {
  const rows = new Map();
  for (const f of rep.files) { const c = (rep.claim.get(f) || { class: '(unclaimed)' }).class, r = rows.get(c) || { files: 0, live: 0, testOnly: 0, none: 0 }; r.files++; const x = rep.reach.get(f); if (x === 'live') r.live++; else if (x === 'test-only') r.testOnly++; else r.none++; rows.set(c, r); }
  return [...rows].sort((a, b) => b[1].files - a[1].files);
}
function why(rep, f) {
  if (!rep.files.includes(f)) return f + ': not a file in this project';
  const r = rep.claim.get(f), out = [f + ': ' + (r ? 'class ' + r.class + (r.why ? ' (' + r.why + ')' : '') : 'UNCLAIMED') + ', reach ' + rep.reach.get(f)];
  (rep.rev.get(f) || []).forEach((x) => out.push('  used by ' + x.from + '  [' + x.how + ']'));
  rep.entries.filter((e) => e.path === f).forEach((e) => out.push('  entry point: ' + e.why));
  return out.join('\n');
}

// ---- Runtime files: what git ignores (data, backups, logs, caches). Same rule, exactly one policy per file, so new clutter shows up as unclaimed. ----
//   manifest.runtime = { skip: [glob], rules: [{ globs, why, keep: true } | { globs, why, scratch: true } | { globs, why, keepNewest: N, maxAgeDays: D }] }
// keep: never listed. scratch: always listed (a leftover with no value). keepNewest / maxAgeDays: the newest N of the rule are kept whatever their age; the rest are
// listed once older than D days (D omitted: listed at once). Deleting these cannot be undone, which is why trim lists them and never guesses.
function listIgnored(root) {
  let out; try { out = cp.execFileSync('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], { cwd: root, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); }
  catch (e) { throw new Error('inventory needs a git checkout at ' + root + ' (git ls-files failed)'); }
  return out.split('\0').filter(Boolean).sort();
}
function runtime(root, manifest, opts) {
  opts = opts || {}; const rt = manifest.runtime || {}, now = opts.now || new Date(), skip = matcher(rt.skip), errors = [], candidates = [];
  const rules = (rt.rules || []).map((r, i) => ({ ...r, i, inc: matcher(r.globs), members: [] })), files = (opts.ignored || listIgnored(root)).filter((f) => !skip(f));
  for (const f of files) {
    const st = opts.stat ? opts.stat(f) : fs.statSync(path.join(root, f), { throwIfNoEntry: false }); if (!st || !st.isFile()) continue;
    const hit = rules.filter((r) => r.inc(f));
    if (!hit.length) { errors.push({ kind: 'unclaimed-runtime', file: f, msg: 'ignored by git and named by no runtime rule: add a rule, or delete it' }); continue; }
    if (hit.length > 1) { errors.push({ kind: 'claimed-twice', file: f, msg: 'runtime rules ' + hit.map((r) => '#' + r.i).join(' and ') }); continue; }
    hit[0].members.push({ file: f, bytes: st.size, at: st.mtimeMs });
  }
  for (const r of rules) {
    if (!r.why) errors.push({ kind: 'rule-undocumented', file: '', msg: 'runtime rule #' + r.i + ' needs why' });
    if (r.keep || !r.members.length) continue;
    const newest = r.scratch ? 0 : (r.keepNewest || 0), minAge = r.scratch || r.maxAgeDays == null ? 0 : r.maxAgeDays * 864e5;
    r.members.sort((a, b) => b.at - a.at).forEach((m, k) => { if (k >= newest && now - m.at >= minAge) candidates.push({ bin: 'runtime', file: m.file, bytes: m.bytes, why: r.why, reversible: false }); });
  }
  return { errors, candidates, rules, files };
}

// ---- Source files that can go: code claimed live or tool that nothing starts, lab files whose entry has expired, and tests left with nothing to test. ----
// All of these are in git, so a delete is one checkout from undone; apply() still insists on a clean tree for them.
function sourceCandidates(rep) {
  const gone = new Set(), why = new Map();
  for (const e of rep.errors) if (e.kind === 'unreachable') { gone.add(e.file); why.set(e.file, e.msg); }
  const expired = new Set(rep.rules.filter((r) => r.class === 'lab' && r.expires && r.why && new Date(r.expires + 'T23:59:59Z') < (rep.now || new Date())).map((r) => r.i));
  for (const f of rep.files) { const c = rep.claim.get(f); if (c && expired.has(c.i) && rep.reach.get(f) !== 'live') { gone.add(f); why.set(f, 'lab entry expired ' + c.expires + ' (' + c.why + ')'); } }
  for (const f of rep.files) {
    if ((rep.claim.get(f) || {}).class !== 'test' || gone.has(f)) continue;
    const to = [...(rep.edges.get(f) || [])].map(([t]) => t).filter((t) => (rep.claim.get(t) || {}).class !== 'test');
    if (to.length && to.every((t) => gone.has(t))) { gone.add(f); why.set(f, 'only tests ' + to.join(', ')); }
  }
  return [...gone].sort().map((f) => ({ bin: 'source', file: f, bytes: (() => { try { return fs.statSync(path.join(rep.root, f)).size; } catch (e) { return 0; } })(), why: why.get(f), reversible: true }));
}

// Delete what trim listed. expect must equal the number listed (the same guard as the Admin tasks); source files need a clean tree.
function apply(root, candidates, opts) {
  opts = opts || {}; const log = opts.log || console.log, go = !!opts.go;
  const mb = (n) => (n / 1048576).toFixed(n >= 1048576 * 10 ? 0 : 1) + ' MB', total = candidates.reduce((a, c) => a + c.bytes, 0);
  candidates.forEach((c) => log('  ' + (c.reversible ? 'source ' : 'runtime') + '  ' + String(mb(c.bytes)).padStart(8) + '  ' + c.file + '   ' + c.why));
  log(candidates.length + ' file(s), ' + mb(total) + (go ? '' : ' would be freed. Nothing deleted (dry run).'));
  if (!go || !candidates.length) return { deleted: [], bytes: 0 };
  if (opts.expect !== candidates.length) throw new Error('Refusing: this lists ' + candidates.length + ' file(s) but --expect is ' + opts.expect + '. Check the list, then repeat with --expect ' + candidates.length + '.');
  const src = candidates.filter((c) => c.reversible).map((c) => c.file);
  if (src.length) { let st = ''; try { st = cp.execFileSync('git', ['status', '--porcelain', '--'].concat(src), { cwd: root }).toString(); } catch (e) { throw new Error('git status failed'); }
    if (st.trim()) throw new Error('Refusing: these source files have uncommitted changes, so a delete could not be undone:\n' + st); }
  const deleted = []; for (const c of candidates) { fs.unlinkSync(path.join(root, c.file)); deleted.push(c.file);
    for (let d = path.dirname(path.join(root, c.file)); d !== root; d = path.dirname(d)) { try { fs.rmdirSync(d); } catch (e) { break; } } }
  log('Deleted ' + deleted.length + ' file(s), ' + mb(total) + ' freed.'); return { deleted, bytes: total };
}

module.exports = { build, summary, why, listFiles, listIgnored, runtime, sourceCandidates, apply, glob, matcher };
