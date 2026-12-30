'use strict';
// Render Home, Browse and Admin against a stub server and check what the reader would see. Not a browser: it proves the screens build without errors and say the right things.
const test = require('node:test'), assert = require('node:assert'), path = require('node:path'), { pathToFileURL } = require('node:url');
const D = require('./helpers/mini_dom'), UI = path.join(__dirname, '..', 'code', 'muse_ui', 'js'), imp = f => import(pathToFileURL(path.join(UI, f)).href);

const item = (id, o = {}) => ({ id, noteId: id, note: 'Note ' + id, claim: 'A fact numbered ' + id + ' that is long enough to read.', quote: '', nHooks: 3, types: ['place'], shelf: 'veins', hooks: [{ label: 'Paris', type: 'place', df: 4 }], ...o });
const stubApi = calls => ({
  shelf: async o => { calls.push(o); const none = o.yours === true; return { name: o.name, total: none ? 0 : 41, page: 1, pages: none ? 1 : 4, size: 12, items: none ? [] : [item(1), item(2, { nHooks: 0, shelf: 'lone', hooks: [] })], hiddenFragments: 0,
    typeCounts: o.manyKinds ? { place: 20, time: 12, person: 9, title: 8, material: 7, day: 6, number: 5, etymon: 4 } : { place: 20, time: 12 }, shelves: { veins: 10, grip: 20, lone: o.type ? 0 : 11, all: o.type ? 30 : 41 },
    sort: o.sort === 'surprise' ? { key: 'length', dir: 'asc', rolled: true } : o.sort ? { key: o.sort, dir: o.dir || 'desc', rolled: false } : { key: 'shuffle', dir: null, rolled: false } }; },
  searchStatus: async () => ({ meaning: { state: 'ready' } }), stickRandom: async () => ({ burr: { id: 1 } })
});
const store = { get: () => ({ meta: { version: 'nug-v6', notes: 6000, burrs: 55989, wordplay: 10, wordplayState: 'ok', wordplayKinds: [{ kind: 'homophone', n: 42 }] }, marks: { use: 3 } }) };
const text = n => n.textContent.replace(/\s+/g, ' ');
// Admin's tiles open a sheet when tapped: find the tile by its title and press it (the mini DOM has no <dialog> methods, so the sheet is given its open attribute instead).
const tapTile = (node, title) => { const b = D.all(node, e => e.tag === 'button' && String(e.className || '').split(' ').includes('cartouche') && text(e).startsWith(title))[0]; assert.ok(b, 'a tile named ' + title); (b.listeners.click || []).forEach(f => f({ target: b })); };

test('screens: Home keeps Facts and Wordplay on screen together, whichever is chosen', async () => {
  D.install(); const { homeView } = await imp('views/home.mjs'), { parse } = await imp('router.mjs'), calls = [];
  const run = async hash => homeView({ route: parse(hash), api: { ...stubApi(calls), pairs: async () => ({ total: 42, page: 1, pages: 2, size: 24, items: [{ id: 'A ~ B', a: 'A', b: 'B', df: 3, grade: 2, wp: 'homophone' }] }) }, store, nav: { go() { } } });
  let { node } = await run('#/'), t = text(node), links = D.all(node, e => e.tag === 'a').map(a => a.attrs.href);
  assert.ok(/Facts/.test(t) && /Wordplay/.test(t) && /Veins/.test(t) && /Rivulets/.test(t));
  assert.ok(links.includes('#/?shelf=veins') && links.includes('#/?type=place') && links.includes('#/?yours=1'));
  assert.ok(!/Overlays|Loops/.test(t) && /Starred only/.test(t) && /Shuffle/.test(t), 'no Overlays row or Loops: Starred only and Shuffle sit in Results');
  assert.strictEqual(calls[0].name, 'all');
  assert.deepStrictEqual(D.all(node, e => e.attrs && e.attrs['data-zone']).map(e => e.attrs['data-zone']), ['facts', 'words', 'results'], 'Home has three areas the keyboard can enter');
  assert.ok(/Results/.test(t) && /55,037|41 facts/.test(t), 'the results sit in a container named Results');
  ({ node } = await run('#/?wp=homophone&shelf=veins')); t = text(node);
  assert.ok(/Facts/.test(t) && /Wordplay/.test(t) && /Veins/.test(t) && /42 pairs/.test(t), 'both blocks stay, and the pairs show below');
  assert.ok(D.all(node, e => /panel--idle/.test(e.className || '')).length === 1);
  const setData = { kind: 'wordplay', handle: { surface: 'A ~ B', wordplay: 'homophone', grade: 2 }, shown: 1, total: 1, items: [], hidden: 0, rank: 1, handleMark: null };
  ({ node } = await homeView({ route: parse('#/?wp=homophone&pair=' + encodeURIComponent('A ~ B')), api: { ...stubApi([]), pairs: async () => ({ total: 42, page: 1, pages: 2, size: 24, items: [] }), set: async () => setData }, store, nav: { go() { }, replace() { } }, actions: {} })); t = text(node);
  assert.ok(/Facts/.test(t) && /Wordplay/.test(t) && /Results/.test(t) && /A ~ B/.test(t), 'opening a pair keeps both panels and shows its facts in Results');
  assert.deepStrictEqual(D.all(node, e => e.attrs && e.attrs['data-zone']).map(e => e.attrs['data-zone']), ['facts', 'words', 'results']);
  assert.strictEqual(D.all(node, e => e.tag === 'h1').length, 1, 'one h1 per page');
});

test('screens: Facts offers All shelves and All kinds, toggles kinds in the address, and explains an empty result', async () => {
  D.install(); const { homeView } = await imp('views/home.mjs'), { parse } = await imp('router.mjs'), calls = [];
  const run = async hash => homeView({ route: parse(hash), api: stubApi(calls), store, nav: { go() { } } });
  let { node } = await run('#/?type=place&shelf=veins'), links = D.all(node, e => e.tag === 'a'), byText = s => links.find(a => text(a).startsWith(s));
  assert.deepStrictEqual([byText('All shelves').attrs.href, byText('All kinds').attrs.href], ['#/?type=place', '#/?shelf=veins'], 'each All drops only its own filter');
  assert.strictEqual(byText('Places').attrs['aria-pressed'], 'true'); assert.strictEqual(byText('Years & dates').attrs.href, '#/?shelf=veins&type=place%2Ctime');
  assert.strictEqual(byText('Places').attrs.href, '#/?shelf=veins', 'choosing a chosen kind removes it');
  assert.ok(/Match/.test(text(node)) === false, 'Match appears only with two kinds');
  ({ node } = await run('#/?type=place,time&match=every')); assert.ok(/Match/.test(text(node)) && /Every chosen/.test(text(node)));
  assert.strictEqual(calls[calls.length - 1].match, 'every'); assert.strictEqual(calls[calls.length - 1].type, 'place,time');
  ({ node } = await run('#/?yours=1')); assert.ok(/Nothing starred matches/.test(text(node)));
});

test('screens: Results holds the order controls, every kind shows (no More fold, no Connects by label), Facts and Wordplay carry a tip, and Start over sits in the Facts header', async () => {
  D.install(); const { homeView } = await imp('views/home.mjs'), { parse } = await imp('router.mjs'), calls = [];
  const api = { ...stubApi(calls), shelf: o => stubApi(calls).shelf({ ...o, manyKinds: true }) };
  const run = async hash => homeView({ route: parse(hash), api, store, nav: { go() { } } }), zone = (node, z) => D.all(node, e => e.attrs && e.attrs['data-zone'] === z)[0];
  let { node } = await run('#/'); let t = text(node);
  assert.strictEqual(calls[calls.length - 1].sort, '', 'the default order is asked for as a shuffle');
  const select = D.all(node, e => e.tag === 'select')[0]; assert.ok(select && /Random order/.test(text(select)) && /Surprise/.test(text(select)) && /Rarest hook/.test(text(select)) && /Note A to Z/.test(text(select)) && /Note date/.test(text(select)), 'the sorter lists every dimension');
  const star = z => D.all(zone(node, z), e => e.tag === 'a' && /^Starred only/.test(text(e))).length; assert.ok(star('results') === 1 && star('facts') === 0, 'the Starred only button and the order live in Results, not in Facts');
  assert.ok(!/Start over/.test(t), 'Start over appears only when something is chosen');
  assert.ok(!D.all(node, e => /chips__more|chip--more/.test(e.className || '')).length && !/Connects by|Fewer/.test(text(zone(node, 'facts'))), 'no kinds fold and no Connects by label');
  assert.ok(!D.all(node, e => e.tag === 'button' && /^More/.test(text(e))).length, 'no More button');
  assert.strictEqual(D.all(node, e => e.className === 'infotip__btn').length, 3, 'Facts, Wordplay and Results each carry a ? tip');
  assert.ok(/Pairs of names that look or sound alike/.test(t) && !/Your facts choices stay where they are\.$/.test(text(zone(node, 'words')).trim()), 'the helper line moved into the tip');
  ({ node } = await run('#/?sort=hooks&dir=asc')); assert.strictEqual(calls[calls.length - 1].sort, 'hooks'); assert.strictEqual(calls[calls.length - 1].dir, 'asc');
  assert.ok(/↑ fewest first/.test(text(zone(node, 'results'))) && /Start over/.test(text(zone(node, 'facts'))), 'a chosen order shows its direction and offers Start over in the Facts header');
  ({ node } = await run('#/?sort=surprise')); t = text(zone(node, 'results'));
  assert.ok(/Lens: claim length/.test(t) && /↑ shortest first/.test(t) && /Re-roll/.test(t), 'Surprise says which lens it rolled, and offers another roll');
  ({ node } = await run('#/?shelf=veins')); assert.ok(/Start over/.test(text(zone(node, 'facts'))));
});

test('screens: Admin shows the status strip and a tile per concern, each opening its sheet with the cards, the reports or the output, and In focus with nothing chosen points to Home', async () => {
  D.install(); const { adminView } = await imp('views/admin.mjs'), { stickView } = await imp('views/stick.mjs'), { parse } = await imp('router.mjs'), Cat = require('../code/lib/ops_catalogue');
  const status = { counts: { notes: 6929, version: 'nug-v6', byVersion: [{ version: 'nug-v6', n: 56559 }], pending: 12, dupes: [{ status: 'dup', n: 1604 }], wordplay: [{ kind: 'homophone', n: 42 }] },
    database: { path: 'vault.db', bytes: 177954816, at: '2026-10-28T12:00:00Z', migrations: { n: 14, last: 'M014' }, backups: [{ name: 'vault.db.bak-1', bytes: 22536192, at: '2026-10-22T17:41:00Z' }], backupBytes: 22536192 },
    money: { spent: 7.99, ceiling: 10, lastCall: '2026-10-27T13:53:00Z', lastRun: { kind: 'nuggetize', started_at: '2026-10-27T12:16:00Z', finished_at: null } },
    files: [{ file: 'muse-marks.jsonl', what: 'Your stars.', bytes: 2048, at: '2026-10-30T10:00:00Z' }, { file: 'muse-events.jsonl', what: 'Usage.', bytes: null, at: null }], leftovers: [{ name: 'vault.db-journal.stale-1', bytes: 12824, at: '2026-10-24T12:59:00Z' }],
    server: { version: 'nug-v6', port: 3005, pid: 1, node: 'v24', upSeconds: 4000, search: { meaning: { ready: true } } } };
  const a = await adminView({ api: { ...stubApi([]), adminStatus: async () => status, adminDrift: async () => ({ ok: true, problems: [], warnings: [] }), adminOps: async () => ({ ...Cat.catalogue(), pending: 12, backups: ['vault.db.bak-1'], setup: { suggested: 'ongoing', done: {} } }), adminJobs: async () => ({ jobs: [] }) }, store }), at = text(a.node);
  const cls = c => D.all(a.node, e => String(e.className || '').split(' ').includes(c)).length;
  assert.ok(/6,929/.test(at) && /12 waiting/.test(at), 'the status strip is on the page'); assert.strictEqual(cls('statusbar'), 1);
  assert.strictEqual(cls('cartouche'), 5, 'five tiles on a set-up install: Keep safe, Tags, Single steps, Reports, Dev tools (Profile needs the profile catalogue from the server, which this stub lacks)'); assert.ok(!/Initial setup/.test(at), 'Initial setup is only for an install with no database');
  assert.ok(/Keep safe/.test(at) && /backed up 22 Oct/.test(at) && /1 leftover to tidy/.test(at) && /Single steps/.test(at) && /Reports/.test(at) && /Dev tools/.test(at), 'each tile says one thing at a glance');
  assert.ok(!/Index the vault|Run drift check|Nothing has run yet/.test(at), 'nothing is open until a tile is tapped: no accordion, no task list on the landing page');
  tapTile(a.node, 'Single steps'); const steps = text(a.node);
  assert.ok(/Index the vault/.test(steps) && /Writes the database/.test(steps) && /Spends money/.test(steps) && /Check first/.test(steps) && !/Do it for real/.test(steps) && !/Counts and health/.test(steps), 'the cards come from the catalogue; the real run waits for a check');
  assert.ok(/Notes ready to process right now: 12/.test(steps) && /database first/.test(steps) && /Nothing has run yet/.test(steps) && /Recent jobs/.test(steps), 'the sheet holds the pending count and the output panel');
  tapTile(a.node, 'Reports'); const rep = text(a.node);
  assert.ok(/56,559/.test(rep) && /170\.\d MB|169\.\d MB/.test(rep) && /\$7\.99/.test(rep) && /80%/.test(rep) && /missing/.test(rep) && /Leftovers/.test(rep), 'the Reports tile opens the counts, database, money, files and server');
  tapTile(a.node, 'Dev tools'); assert.ok(/Run drift check/.test(text(a.node)) && /Full test run/.test(text(a.node)), 'Dev tools opens the drift check and the developer tasks');
  const bad = await adminView({ api: { adminStatus: async () => { throw new Error('nope'); } }, store }); assert.ok(/Could not read the status: nope/.test(text(bad.node)));
  const s = await stickView({ route: parse('#/stick'), api: stubApi([]), nav: {}, actions: {} }); assert.ok(/Nothing in focus yet/.test(text(s.node)) && D.all(s.node, e => e.tag === 'a' && e.attrs.href === '#/').length === 1);
});

test('screens: Pagination and Recently in focus are their own landmarks, outside Results', async () => {
  D.install(); const { homeView } = await imp('views/home.mjs'), { parse } = await imp('router.mjs');
  const api = { ...stubApi([]), pairs: async () => ({ total: 0, page: 1, pages: 1, size: 24, items: [] }) };
  const { node } = await homeView({ route: parse('#/'), api, store, nav: { go() {}, openNote() {} }, build: (n, p) => '#/' + n });
  const results = D.all(node, e => e.attrs && e.attrs['aria-label'] === 'Results')[0], pager = D.all(node, e => e.attrs && e.attrs['aria-label'] === 'Pagination')[0];
  assert.ok(results && pager, 'both exist'); assert.strictEqual(D.all(results, e => e === pager).length, 0, 'the pager is not inside Results');
  assert.strictEqual(D.all(results, e => e.className && /\bfacts\b/.test(e.className)).length, 1, 'the cards are inside Results');
});

test('screens: the word chips on a Home fact card are links to that word', async () => {
  D.install(); const { homeView } = await imp('views/home.mjs'), { parse } = await imp('router.mjs');
  const api = { ...stubApi([]) }, base = api.shelf;
  api.shelf = async o => { const r = await base(o); return { ...r, items: r.items.map(i => ({ ...i, hooks: [{ id: 'jammu', label: 'Jammu', type: 'place', df: 5 }] })) }; };
  const { node } = await homeView({ route: parse('#/'), api, store, nav: { go() { } }, actions: {} });
  assert.ok(D.all(node, e => e.tag === 'a' && e.attrs.href === '#/set/jammu?from=home').length >= 1, 'a hook chip links to its set page');
});

test('screens: Admin draws the catalogue\'s tiles in the server\'s order, the flows keep theirs, and a task no tile places still appears under More', async () => {
  D.install(); const { planFlow, planTiles, suggestedMode } = await imp('views/admin_tasks.mjs'), Cat = require('../code/lib/ops_catalogue'), cat = Cat.catalogue();
  assert.deepStrictEqual(planTiles(cat).map(t => t.id), ['safe', 'tags', 'profile', 'steps', 'reports', 'dev'], 'six tiles; Initial setup only on an empty install');
  assert.strictEqual(planTiles(cat, { empty: true }).at(-1).id, 'setup');
  const by = Object.fromEntries(planTiles(cat).map(t => [t.id, t]));
  assert.deepStrictEqual(by.safe.tasks.map(t => t.id), ['backup', 'tidy', 'restore', 'migrate']);
  assert.deepStrictEqual(by.steps.tasks.map(t => t.id), ['fetch-vault', 'vault-sync', 'index', 'nuggetize', 'dedupe', 'wordplay', 'search-build', 'ollama-start']);
  assert.deepStrictEqual(by.dev.tasks.map(t => t.id), ['check', 'audit', 'find-notes', 'heuristics']);
  const shown = new Set(planTiles(cat).flatMap(t => t.tasks.map(x => x.id)));
  assert.deepStrictEqual(Cat.TASKS.map(t => t.id).filter(id => !shown.has(id) && !cat.onPage.includes(id)), [], 'every task not shown elsewhere is in a tile');
  const setup = planFlow(cat, 'setup'); assert.deepStrictEqual(setup.groups[0].items.map(i => i.task.id), ['migrate', 'vault-sync', 'index', 'nuggetize', 'refresh-process', 'heuristics', 'backup']);
  const grown = { ...cat, tasks: [...cat.tasks, { id: 'mystery', area: 'brand-new', title: 'Mystery', params: [] }] };
  assert.deepStrictEqual(planTiles(grown).at(-1).tasks.map(t => t.id), ['mystery'], 'a task no tile places still appears, in a More tile'); assert.strictEqual(planTiles(grown).at(-1).id, 'more');
  assert.strictEqual(planFlow({ tasks: [] }, 'setup'), null, 'no order from the server, no plan');
  assert.strictEqual(suggestedMode({ setup: { suggested: 'setup' } }), 'setup'); assert.strictEqual(suggestedMode({}), 'ongoing');
});

test('screens: Initial setup is a tile only on an install without notes and facts: it numbers the steps, marks what is done, and Muse being behind the database shows under the board', async () => {
  D.install(); const { adminView } = await imp('views/admin.mjs'), Cat = require('../code/lib/ops_catalogue');
  const status = { counts: { notes: 3, version: 'nug-v6', byVersion: [], pending: 3, dupes: [], wordplay: [] }, database: { path: 'vault.db', bytes: 1000, at: null, migrations: { n: 18, last: 'M018' }, backups: [], backupBytes: 0 },
    money: { spent: 0, ceiling: 10, lastCall: null, lastRun: null }, files: [], leftovers: [], server: { version: 'nug-v6', port: 3005, pid: 1, node: 'v24', upSeconds: 5, search: null },
    freshness: { loadedAt: '2026-11-14T06:00:00.000Z', newFacts: 2, newWordplay: 0, newDuplicateFlags: 1, stale: true } };
  const cat = { ...Cat.catalogue(), pending: 3, setup: { suggested: 'setup', done: { migrate: true, index: true } } };
  const a = await adminView({ api: { ...stubApi([]), adminStatus: async () => status, adminDrift: async () => ({ ok: true, problems: [], warnings: [] }), adminOps: async () => cat, adminJobs: async () => ({ jobs: [] }) }, store: {} });
  assert.ok(/Initial setup/.test(text(a.node)) && /new install/.test(text(a.node)), 'the tile is there, and amber'); tapTile(a.node, 'Initial setup');
  const at = text(a.node), steps = D.all(a.node, e => String(e.className || '').split(' ').includes('step__n')).map(e => e.textContent);
  assert.ok(/Set up Muse/.test(at) && /Makes the database and every table in it/.test(at), 'the sheet holds the setup flow'); assert.deepStrictEqual(steps, ['1', '2', '3', '4', '5', '6', '7'], 'the seven setup steps are numbered in order');
  assert.strictEqual((at.match(/looks done/g) || []).length, 2, 'migrate and index are marked done');
  assert.ok(/Muse is behind the database/.test(at) && /2 new facts, 1 duplicate flag/.test(at) && /muse restart/.test(at), 'the staleness notice says what changed and what to run');
});

test('screens: Tags is its own tile: three numbered steps, the review list inside step 2 with its buttons, paged, and the tile says how many tags wait', async () => {
  D.install(); const { adminView } = await imp('views/admin.mjs'), Cat = require('../code/lib/ops_catalogue'), { planFlow, planTiles } = await imp('views/admin_tasks.mjs');
  const status = { counts: { notes: 3, version: 'nug-v6', byVersion: [], pending: 0, dupes: [], wordplay: [] }, database: { path: 'vault.db', bytes: 1000, at: null, migrations: { n: 20, last: 'M020' }, backups: [], backupBytes: 0 },
    money: { spent: 0, ceiling: 10, lastCall: null, lastRun: null }, files: [], leftovers: [], server: { version: 'nug-v6', port: 3005, pid: 1, node: 'v24', upSeconds: 5, search: null }, freshness: { loadedAt: '2026-11-17T05:56:00.000Z', stale: false } };
  const cat = { ...Cat.catalogue(), pending: 0, setup: { suggested: 'ongoing', done: {} } };
  assert.deepStrictEqual(planFlow(cat, 'tags').groups[0].items.map(i => i.task ? i.task.id : i.note), ['tag', 'review-tags', 'tag-writeback']);
  assert.ok(!planTiles(cat).some(t => t.id !== 'tags' && t.tasks.some(x => x.id === 'tag' || x.id === 'tag-writeback')), 'the tag tasks live only in the Tags tile');
  const seen = [];
  const a = await adminView({ api: { ...stubApi([]), adminStatus: async () => status, adminDrift: async () => ({ ok: true, problems: [], warnings: [] }), adminOps: async () => cat, adminJobs: async () => ({ jobs: [] }),
    adminTags: async p => { seen.push(p); return { available: true, total: 60, matching: 60, shown: 2, untagged: 10, approvedUnwritten: 2, waiting: [{ tag: 'craft', notes: 2, titles: ['Japanese Parquetry'], candidates: [], suggestions: ['arts/handicraft'] }, { tag: 'history', notes: 1, titles: ['X'], candidates: ['arts/history', 'sports/history'], suggestions: [] }] }; } }, store: {} });
  assert.ok(/60 to review/.test(text(a.node)), 'the tile says how many new tags wait'); tapTile(a.node, 'Tags');
  const notes = D.all(a.node, e => String(e.className || '').split(' ').includes('task--note')), review = notes.find(n => /Review the new tags/.test(text(n)));
  assert.ok(review && /craft/.test(text(review)) && /Accept tag/.test(text(review)) && /Reject tag/.test(text(review)) && /arts\/handicraft/.test(text(review)) && /arts\/history/.test(text(review)), 'the list is inside the review step');
  assert.ok(/Apply decisions/.test(text(review)) && /Clear decisions/.test(text(review)) && /Per page/.test(text(review)) && /of 60/.test(text(review)), 'queued decisions and a pager with a per-page choice');
  assert.deepStrictEqual(seen[0], { page: 1, size: 24, filter: 'all', q: '' }, 'the first page is asked for with the default size');
  assert.ok(!/up to date|behind the database/.test(text(review)), 'the review step does not carry the restart notice');
});

test('screens: Search puts its facts in a Results area (so h j k l and R reach them), with a pager above and below that the keyboard can tell apart', async () => {
  D.install(); const { searchView } = await imp('views/search.mjs'), { parse } = await imp('router.mjs');
  const result = i => ({ burrId: i, noteId: i, claim: 'India fact ' + i + ' about trade.', quote: null, note: 'Note ' + i, basis: false, via: { words: true, meaning: false }, sim: null, starred: false });
  const run = async (over, hash) => (await searchView({ route: parse(hash), api: { search: async () => ({ q: 'india', mode: 'words', band: null, notices: [], results: [result(1), result(2)], paged: true, page: 1, pages: 3, size: 12, total: 30, ...over }) }, nav: { go() {} } })).node;
  const labelled = (node, label) => D.all(node, e => e.attrs && e.attrs['aria-label'] === label);
  const cards = n => D.all(n, e => e.className && /\bfacts\b/.test(e.className)).length;
  // paged word search: the pagers are landmarks, so the facts MUST sit in a labelled area of their own or the keyboard cannot reach them
  let node = await run({}, '#/search?q=india&meaning=off');
  const res = labelled(node, 'Results'); assert.strictEqual(res.length, 1, 'one Results area'); assert.strictEqual(cards(res[0]), 1, 'the facts list is inside it');
  assert.strictEqual(labelled(node, 'Pagination').length, 1, 'a pager above'); assert.strictEqual(labelled(node, 'Pagination, end of results').length, 1, 'a pager below, named differently');
  assert.ok(/\bpanel--results\b/.test(res[0].className), 'same Results panel as Home (shared ResultsPanel)'); assert.ok(/1,?\d* facts|\d+ facts/.test(D.all(res[0], e => e.tag === 'small').map(e => e.textContent).join(' ')), 'it shows a count');
  assert.ok(D.all(res[0], e => e.attrs && e.attrs['aria-label'] && /^Pagination/.test(e.attrs['aria-label'])).length === 0, 'pagers are outside Results');
  const order = []; D.walk(node, e => { const l = e.attrs && e.attrs['aria-label']; if (l === 'Pagination' || l === 'Results' || l === 'Pagination, end of results') order.push(l); });
  assert.deepStrictEqual(order, ['Pagination', 'Results', 'Pagination, end of results'], 'pager, results, pager: top to bottom');
  // unpaged (meaning search, or one page): still a Results area, no pager
  node = await run({ paged: false, pages: 1, mode: 'question' }, '#/search?q=india');
  assert.strictEqual(labelled(node, 'Results').length, 1); assert.strictEqual(labelled(node, 'Pagination').length + labelled(node, 'Pagination, end of results').length, 0);
  // fact numbers continue across pages
  node = await run({ page: 2 }, '#/search?q=india&meaning=off&page=2');
  assert.ok(/\b13\b/.test(D.all(node, e => e.className && /fact__n/.test(e.className)).map(e => e.textContent).join(' ')), 'page 2 starts at 13');
});
