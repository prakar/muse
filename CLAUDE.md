# Quarry: guide for Claude Code

Quarry turns the author's Obsidian vault into a SQLite store of burrs (atomic claims), hooks/bristles (shared handles) and sparks (surprising connections), to help him write quizzes. It surfaces connections; it never writes questions.

Stance: deterministic first, local ML second, LLM last. The LLM proposes, deterministic code disposes.

## Known limit (read before trusting coverage)
The extractor reads only the first 6,000 characters of each note (`MAX_BODY_CHARS`, `code/lib/burrs.js`) and takes at most 6, 10 or 14 burrs per note. 24% of notes and about half of all characters are beyond it. Details and numbers: the warning at the top of the vault note `QUARRY - Muse Design`; the plan: `code/lab/STATUS.md`, section "Roadmap", track A.

## Read first
- `code/lab/STATUS.md` (repo): current state and the execution checklist.
- Design docs have ONE canonical home: the author's vault, in the design-notes folder (set `notes_dir` in muse.yaml) (index: `QUARRY MOC.md`). Edit them there only. Code state and the execution checklist have one home too: `code/lab/STATUS.md`. The claude.ai Project QUARRY holds pointer stubs under the old `claude/` names; never copy design text into the Project or the repo.

| Project stub | Canonical note | Role |
|---|---|---|
| `muse-constitution.md` | vault `QUARRY - Muse Constitution.md` | Binding rules and decisions (Decision 7: quiz material) |
| `muse-design.md` | vault `QUARRY - Muse Design.md` | Design; "The heuristics are the spec"; checklist H1-H7 |
| `muse-search-design.md` | vault `QUARRY - Muse Search and Embeddings Design.md` | Search layers, nameable link, embeddings evidence, central embeddings server, degradation |
| `quiz-corpus-lessons.md` | vault `QUARRY - Heuristics Commons.md` | The 71 link heuristics |
| `heuristics-illustrations.md` | vault `QUARRY - Heuristics Illustrations.md` (journal vault only) | Source fragment per heuristic (other setters' quizzes) |
| `quiz-backtest.md` | vault `QUARRY - Quiz Backtest.md` | Backtest findings and what is not yet done |
| `yaksha-design.md` | vault `QUARRY - Yaksha Design.md` | The asker |
| `dipaka-design.md` | vault `QUARRY - Dipaka Design.md` | The lamp (user-triggered LLM surface) |
| `muse-feedback-round-1.md` | vault `QUARRY - Muse Feedback Round 1.md` | First author verdicts |
| `tagger-v2-roadmap.md` | vault `tagger-v2-roadmap.md` | Tagger roadmap |
| `lab-status.md` | `code/lab/STATUS.md` (this repo) | Code state, numbers, execution checklist |

Project-only working papers (single copy, not duplicated): `nug-v6-backlog.md`, `deterministic-first-deliverable.md`, `bakeoff-results-2026-10-25.md`, `rust-candidates.md`, `text-extraction-failures-and-libraries.md`.

## Standing rules
- One canonical home per fact. Link to it, never copy it. Anything derived (the heuristic registry, tables) is generated from its sources and carries a test that fails on drift. Say so whenever you add a new document or data file.
- Quizzes (own or others') are for patterns and backtests only, read-only, outside the burr store and the vault. Only the author's own quiz data may be imported into the `knowledge` vault (the only one Quarry reads). Notes quoting other setters' fragments stay in `journal`, never `knowledge`. Quiz files and extracts stay in gitignored `backtest/`, never in the repo.
- Commit, push and vault-git rules are not repeated here. They live in dotfiles `claude/common.md` (release rule, vault git) and `claude/env/<name>.md`, loaded at session start. Edit them there.
- Lab work lives in `code/lab/`; lab outputs in `code/lab/out/`. Lab spend log: `code/lab/out/spend.jsonl`. Ask before raising spend caps beyond what was agreed.
- Eval snapshots: use sqlite `.backup`, not `VACUUM INTO`.
- Run tests with the repo's test command before saying work is done.
- LLM calls (permanent, applies to every project): every LLM call goes through `code/lib/llm.js`, and the model is always chosen by `llm-model-resolver` (`resolveModel`), never hard-coded. Choose cost per call with `profile`: `economy` (default) or `flagship`. Only exception: lab bake-offs may pin a model via an explicit `--model` flag. Guard: `test/llm_routing.test.js`. Never bypass the resolver or add a direct provider call.

## Vault copy (read before touching VAULT_PATH)
`VAULT_PATH` is a git-free COPY of the vault (`../quarry-data/knowledge`), never the real vault (`~/md-vaults/knowledge`). The indexer and all Muse code read only the copy. Its only writer is the Admin task "Copy the vault in" (`vault-sync`, `rsync -a --delete`, excluding `.git` and `.obsidian`); "Bring Muse up to date" runs it as step 1. A real run recreates a missing folder; a dry run cannot, so a dry run on a missing copy fails with "Vault path is not a readable directory". Tag writeback targets the real vault, never the copy. `vaultPaths()` in `code/lib/ops_catalogue.js` refuses an unset path, a missing source, a target inside the source, or a target holding `.git`. Why it exists: on 25 Oct several tools wrote into the notes (legacy `server.js`, `form_normalise.js`, `tagger.js`), so `VAULT_PATH` had to be a copy. Those writers were removed on 15 Nov (`b79070b`, `28b0a32`). Today only tag writeback writes notes, and it targets the real vault, so the copy is no longer a write-safety measure. It remains a stable snapshot to index and a reviewable gate (the copy's dry run lists what will be added, changed and removed). Retiring it is a redesign (`vaultPaths`, `vault-sync`, the refresh sequence, tests, docs), not a config change; the 7 Dec dotfiles commit `51956bd` changed config only and was reverted. Where it comes from: ONE resolver, `vaultRootInfo()` in `code/lib/note_path.js`. An explicit `VAULT_PATH` wins; otherwise the copy is derived, `<quarry folder>/../quarry-data/knowledge`, even when the folder is missing. A result equal to or inside the real vault (`MUSE_VAULT_SRC`, default `~/md-vaults/knowledge`) is refused, whatever its source. Every entry point calls it and logs the value with its source; `test/vault_path_single_source.test.js` fails if a new file reads `env.VAULT_PATH` itself. Never export `VAULT_PATH` from a shell rc, `.env` or a unit: a stale export once pointed a homelab shell at the real vault. `mise.toml` no longer sets it (26 Dec 2026). The homelab `.env` line is removed by hand once the log shows `source: default`. `MUSE_VAULT_ROOT` is the real vault, where notes open for display; `MUSE_VAULT_SRC` is the copy's source (default `~/md-vaults/knowledge`). Do not remove the copy design without asking.

## Excluding a note
A note excludes itself from Muse with the frontmatter property `quarry_exclude: true` (a checkbox in Obsidian). `code/lib/exclude_flag.js` is the one home. The indexer reads the property and sets `vault_notes.quarry_exclude`; `exclude_source` records who set it: `note` (the property) or `manual` (a flag set by hand in the database, left by Quarry v1). Removing the property clears only a `note` flag; a `manual` flag is never cleared by a missing property. Integrity warns about each manual flag (`exclude-unflagged`) and about notes named `... MOC` that are not excluded (`moc-unflagged`). Excluded notes are never extracted, searched, shown or tagged. Never set the flag in the database alone: a rebuilt or seeded database forgets it. A note with no frontmatter cannot carry the property. `--diff` re-reads a note only when its file time changed, so after editing the property run Bring Muse up to date; a note whose file time did not change needs `--full` once. A `muse-exclude` tag was tried and dropped on 27 Dec 2026; the tag means nothing.

## Machines
Environments are named by the SessionStart hook (`macbook`, `homelab`). Code: `macbook` is the source of truth (edit there, push, `homelab` pulls via `muse_deploy.sh`); `homelab` never edits code, units or tests in `~/dev/quarry` (clean, fast-forward only), so it has nothing to commit there. Data: `homelab` is the truth: `vault.db` (which holds the spend ledger, table `api_budget`), `muse-*.jsonl`, `muse-cache.db`, the search vectors, and backups (`backups/*.db` and `vault.db.bak-*` beside the database). `code/lab/out/spend.jsonl` is lab output, not Muse data. Deploy: dotfiles `Linux/homelab/ops/muse_deploy.sh`, linked to `~/dev/ops/muse_deploy.sh` by `Linux/link.sh`; it is the only way code reaches `homelab`. Never copy data from `macbook` to `homelab` except as a deliberate one-time seed (done 26 Dec 2026). `code/lab/out/cmudict.dict` is gitignored data; without it on a machine, wordplay skips rhymes and sound-alikes.

Machine role: set `role: staging` in `muse.yaml` (or `MUSE_ROLE`) on the machine with no Obsidian, so the first step of "Bring Muse up to date" fetches the vault (fast-forward only). The default, `dev`, skips that step.

The `muse` command is the project's own: `bin/muse` runs `code/muse_cli.js` on every machine, so a command is written once and reaches `homelab` with the deploy. Link it onto the PATH (`ln -s ~/dev/quarry/bin/muse ~/.local/bin/muse`). The Mac's shell function (dotfiles `zsh/quarry.zshrc.local`) adds only what needs tmux, the browser or git. On a staging machine the service commands (`status`, `start`, `stop`, `restart`, `logs`) act on the `muse` systemd user unit only; going wider (another unit, `daemon-reload`, sudo) needs the owner.

## Heuristic registry
`code/data/heuristics.json` is GENERATED (`npm run heuristics`; `npm run heuristics:check`). Authored fields are in `code/data/heuristic_overlay.json`; names and tags come from the vault note `QUARRY - Heuristics Commons`, fragment counts from `QUARRY - Heuristics Illustrations`. It must hold no quiz text. Findings and plan: vault note `QUARRY - Heuristics Gap Analysis`. Set `QUARRY_VAULT_NOTES` if the vault notes are not at the default path.

## In progress
Reverse-engineering the 71 heuristics into burrs, bristles, sparks and the judge. H1 (registry) and H2 (gap analysis) are done; the order of work is in the vault note `QUARRY - Heuristics Gap Analysis`.
