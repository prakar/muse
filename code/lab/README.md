# lab — what is left

The experiments that chose Muse's deterministic methods are finished and removed (their findings live in the project docs and the code they produced; the scripts are in git history). What stays here is still used:

- data.js           loads burrs from a database (`loadBurrs`, `loadDupes`); used by `npm run wordplay`
- boiler.js         drops burrs that say nothing about the world; used by `npm run wordplay`
- wordplay_scan.js  the wordplay scan behind `npm run wordplay`
- long_notes.js     head-versus-tail extraction on the largest notes (calls the LLM; `--dry-run` first; see STATUS.md, Roadmap track A)
- STATUS.md         code state and execution checklist

`out/` is gitignored: `cmudict.dict` (pronunciation dictionary for `npm run wordplay`), `cache/pilot_embeddinggemma.jsonl` (vectors reused by `code/search_build.js`), `spend.jsonl` (LLM spend log), `nug-v6/` (measurements cited by the heuristic registry), `heuristics_table.md`.
