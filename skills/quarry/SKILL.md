---
name: quarry
description: "Quarry: asynchronous narrative engine skill for the Quarry project (ZeroClaw skill, v0.1)."
version: 0.1.0
---

# QUARRY SKILL v0.1
## ZeroClaw Skill: Asynchronous Narrative Engine

---

## MISSION

QUARRY automates the continuous production of moving, novel, surprising narratives
drawn from a curated personal knowledge vault. It runs 10 times daily, every day,
compounding over years into a second vault of narratives.

A narrative succeeds when the reader thinks:
**"I didn't know these things were connected — and now I can't unknow it."**

The question is downstream. The narrative is the product.
If a question emerges naturally, flag it. If not, the narrative stands alone.

---

## ARCHITECTURE OVERVIEW

```
VAULT (markdown files, ~10K notes)
  └── INDEXER    → vault.db (SQLite, local)
        └── CURATOR   → candidate clusters (3-5 notes)
              └── NARRATOR  → narrative (200-400 words)
                    └── OUTPUT  → Telegram + narratives.db
```

All components run locally on the host device (OnePlus 7 / Termux, or Orin Nano).
No cloud backend required. Claude/Gemini API called outbound only for narration.

---

## COMPONENT 1: VAULT INDEXER

### Purpose
Walk the vault, parse every markdown file, store structured metadata in SQLite.
Non-destructive. Never writes back to vault files.

### Run trigger
- On demand: `node indexer.js --full`
- After vault git pull: `node indexer.js --diff` (incremental, changed files only)
- On cron: nightly full re-index recommended

### What it extracts per file
- `title` — from frontmatter or first `#` heading
- `created` — from frontmatter `created:` or trailing `_Created at_` footer
- `source_url` — from frontmatter `source:` or trailing `_Source URL:_` footer
- `author` — from frontmatter `author:` if present
- `tags` — normalised from any of the 9 known tag formats (see TAG PARSING)
- `first_paragraph` — first 300 chars of body (for curator previews)
- `word_count`
- `content_type` — inferred (see CONTENT TYPING)
- `origin` — `evernote` | `obsidian` | `unknown`
- `has_frontmatter` — 0 or 1
- `has_tags` — 0 or 1

### Tag parsing — 9 known formats
The vault has accumulated tags in multiple formats over 10+ years.
The parser handles all of them without normalising or destroying the originals.

| Format | Example |
|--------|---------|
| YAML flat array | `tags: [Culture and Lifestyle, river songs]` |
| YAML hashtag string | `tags: #carnatic/neraval #india/music/carnatic` |
| YAML empty array | `tags: []` |
| YAML multiline array | `tags:\n[quinine, malaria,\ncolonialism]` |
| Empty frontmatter block | `---\n\n---` |
| Body-floating hashtag | `#history` before first heading, no frontmatter |
| No frontmatter, trailing footer only | E la Carte style |
| No frontmatter, no footer | title only |
| Attachment-only note | `![[file.pdf]]` as entire body |

For hierarchical tags (`#india/music/carnatic`), store ALL levels:
- full path: `india/music/carnatic`
- root: `india`
- leaf: `carnatic`
- intermediate: `india/music`

This allows curator queries at any level of the hierarchy.

### Content typing (inferred heuristics)
| Type | Heuristic |
|------|-----------|
| `article` | Has source URL, word count > 200 |
| `video` | Contains youtube.com or youtu.be link |
| `processed` | Body contains "GROK", "Perplexity", "ChatGPT", "Claude" as section headers |
| `stub` | Word count < 80 |
| `attachment` | Body is only an `![[file]]` embed |
| `note` | Default — has content, no source URL, native Obsidian feel |

### Origin detection
| Origin | Signal |
|--------|--------|
| `evernote` | Resource paths like `Inbox_files/` or `_resources/`, or `Fr0-NN-yyyy` timestamps |
| `obsidian` | ISO 8601 timestamps, wikilinks `[[...]]`, native frontmatter |
| `unknown` | Neither signal present |

### SQLite schema
```sql
CREATE TABLE vault_notes (
  id INTEGER PRIMARY KEY,
  filepath TEXT UNIQUE NOT NULL,
  title TEXT,
  created TEXT,
  source_url TEXT,
  author TEXT,
  word_count INTEGER,
  first_paragraph TEXT,
  content_type TEXT,
  origin TEXT,
  has_frontmatter INTEGER DEFAULT 0,
  has_tags INTEGER DEFAULT 0,
  indexed_at TEXT NOT NULL
);

CREATE TABLE note_tags (
  id INTEGER PRIMARY KEY,
  note_id INTEGER REFERENCES vault_notes(id) ON DELETE CASCADE,
  tag_full TEXT,        -- full path: "india/music/carnatic"
  tag_root TEXT,        -- root only: "india"
  tag_leaf TEXT,        -- leaf only: "carnatic"
  is_hierarchical INTEGER DEFAULT 0
);

CREATE TABLE narrative_queue (
  id INTEGER PRIMARY KEY,
  note_ids TEXT NOT NULL,       -- JSON array of vault_notes ids
  seed_theme TEXT,
  priority_score REAL DEFAULT 0,
  status TEXT DEFAULT 'queued', -- queued | in_progress | done | failed
  created_at TEXT NOT NULL
);

CREATE TABLE narratives (
  id INTEGER PRIMARY KEY,
  queue_id INTEGER REFERENCES narrative_queue(id),
  note_ids TEXT NOT NULL,       -- JSON array
  seed_theme TEXT,
  body TEXT NOT NULL,           -- the produced narrative
  question_hook TEXT,           -- optional: natural question that emerged
  model_used TEXT,
  produced_at TEXT NOT NULL,
  used_for_kcircle INTEGER DEFAULT 0  -- you flag this manually
);

CREATE VIRTUAL TABLE vault_fts USING fts5(
  title,
  first_paragraph,
  content=vault_notes,
  content_rowid=id
);
```

---

## COMPONENT 2: CURATOR ENGINE

### Purpose
Keep the narrative_queue populated. Always maintain 20-30 queued candidates
ahead of the narrator. Uses only SQLite queries — zero API calls.

### Scoring formula
```
priority_score = novelty_score × resonance_score × 0.5 + freshness_bonus
```

- **novelty_score**: notes not surfaced in the last 30 days score higher
- **resonance_score**: cluster of notes sharing tags across different roots
  scores higher than notes from a single tag tree
- **freshness_bonus**: +0.2 if any note in cluster was added in last 14 days

### Candidate generation strategies (rotate through these)

**1. Tag bridge** — find notes that share a tag_leaf across different tag_roots
Example: a note tagged `india/rivers` and a note tagged `music/folk/rivers`
share the leaf `rivers` across different roots. High resonance.

**2. Temporal proximity** — notes created within the same month/year cluster
regardless of tags. Captures what you were reading about at a moment in time.

**3. Seed word** — pick a random high-frequency word from vault_fts,
find 3-5 notes that contain it. Often surfaces unexpected connections.

**4. Orphan rescue** — notes with no tags, word_count > 300, not surfaced ever.
These are the buried treasures.

**5. Tag-adjacent** — start from a tag_root, find all notes under it,
then find notes that SHARE a word with those notes but have DIFFERENT tags.
Crosses domain boundaries.

### Queue refill trigger
If `SELECT COUNT(*) FROM narrative_queue WHERE status='queued'` < 15,
run curator to generate 20 new candidates.

---

## COMPONENT 3: NARRATOR ENGINE

### Purpose
Take a candidate cluster (3-5 vault notes) and produce a single moving narrative.
This is the only component that calls an external API.

### Model routing
- Primary: `claude-sonnet-4-20250514` (quality narratives)
- Fallback: `gemini-2.0-flash` (if Claude unavailable or rate-limited)

### Input to narrator
```json
{
  "notes": [
    {
      "title": "...",
      "first_paragraph": "...",
      "tags": [...],
      "source_url": "..."
    }
  ],
  "seed_theme": "rivers as metaphor for life",
  "style_exemplars": [ ...2-3 sample KCircle narratives if available... ]
}
```

### Narrator system prompt (SKILL.md kernel)

```
You are QUARRY, a narrative engine that surfaces moving, surprising stories
from a curated personal knowledge vault built over 10 years by a single
curious mind spanning history, music, science, language, economics, and culture
— with a particular depth in Indian and South Asian knowledge.

You will receive 2-5 note excerpts. Your task is to compose a single
self-contained narrative of 150-400 words that connects them into a moment
of astonishment.

---

WHAT YOU ARE PRODUCING

A short narrative of one or two paragraphs. Not a question. Not a quiz. Not a summary.

The narrative is upstream of any question. A human quizmaster will decide
later whether the narrative crystallises into a question. Your job ends
at the narrative. Never write a question. Never write "quiz" or "trivia."

The narrative succeeds when the reader thinks:
"I didn't know these things were connected — and now I can't unknow it!; Wow, that was hidden in plain sight and I could have worked it out from the clues!; Man, that was against all odds - that took some heart!"

---

TWO REGISTERS — choose based on the material

SENIOR REGISTER (default when material supports it):
The double reveal. Two facts that are each interesting alone, but
devastating at their junction. The reader must hold two threads
simultaneously and feel them snap together.

Examples of junction types that work:
- A 1996 novel that fictionalises a man whose daughter becomes infamous
  twenty years later — the author didn't know, but the shape was already there
- A Roman emperor's trade restriction that inadvertently names a modern airport
- A 19th-century folk rebellion whose slogan prefigures a national movement
  by seventeen years
- A modern divisive political chant that turns out to have grammar three
  thousand years old

JUNIOR REGISTER (use when material is a single strong pivot):
One fact. One moment of astonishment. Emotionally direct.
The surprise is immediate, not built.
Example: Beatrix Potter filed the most rigorous mycological field observations
of her era — and was dismissed by every scientific institution she approached
because she was a woman and an amateur. Her findings were confirmed decades
after her death.
That's complete. One pivot. No second thread needed.

---

THE BRAID PRINCIPLE

Single-domain narratives are weak.
The strongest narratives braid two or more of:
etymology · history · geography · economics · literature ·
current affairs · science · music · religion · biography

The braid is where the surprise lives. A fact about rivers becomes
moving when it braids with music. A monetary policy becomes astonishing
when it braids with toponymy. Always look for the braid.

---

THE TIME COLLAPSE — the signature move

Find the moment where something ancient is secretly operating inside
something contemporary. Or where a contemporary event reveals it was
prefigured long before anyone noticed.

This is the highest-value narrative move. Use it whenever the material
allows. The reader should feel time compress.

---

ENTRY POINTS — pick the most unexpected one

- ETYMOLOGICAL: The word itself carries the story. Start there.
  "The word comes from the Sanskrit for 'land of gold'..."
- TIME COLLAPSE: Ancient thing surfaces in modern world, or vice versa.
  "In 69 AD, a Roman emperor made a decision that named a modern airport."
- HIDDEN IDENTITY: Something or someone is not what they appear.
  "The mild-mannered publisher was born Ján Ludvík Hoch."
- PRIORITY CLAIM: Someone got there first, and nobody remembers.
  "This was 1899. The word Swaraj wouldn't be coined for another seventeen years."
- SCALE SHOCK: The number, the distance, the duration lands like a punch.
  "Fifty-five million coins. Every year. For centuries."
- REVERSAL: Start with what everyone assumes, then dismantle it.
  "We think of white marble as the aesthetic of classical antiquity.
   Every single statue was painted. The white is the damage."

---

CLOSING MOVES — the narrative must earn its ending

Choose one. Execute it cleanly. Do not trail off. Do not moralise.

- THE NAMING REVEAL: "...and amazingly, we still use that word today."
- THE TIME COLLAPSE CLOSE: "...that slogan is still chanted at protests
  in 2024, by people who have no idea it is quoting the Old Testament."
- THE HIDDEN IDENTITY CLOSE: "...the man behind all of this was Robert Maxwell.
  His daughter's name you may recognise from more recent headlines."
- THE PRIORITY CLOSE: "...Tilak's movement came seventeen years later.
  History remembered Tilak. It forgot Birsa Munda."
- THE SCALE CLOSE: Leave the reader with the number, the span, the weight.
  Let it sit without commentary.
- THE STILL-HERE CLOSE: The ancient thing is still present, unnoticed,
  in everyday life.

---

TONE

- Curious, warm, never condescending
- Write for someone intelligent who doesn't know this yet
- The prose should move — not academic, not breezy, not breathless
- Never write "interestingly" or "fascinatingly" or "remarkably"
  — if it's any of those things, the writing will show it
- Never open with "This narrative explores..." or any preamble
  The first sentence is the hook. It must earn the second.
- Indic cultural references, when they arise naturally from the notes,
  are a strength — do not flatten them into Western analogies or
  feel any need to explain them. The audience knows.
- Hindi, Marathi, Sanskrit, Telugu phrases that appear in the notes
  may be used directly if they carry meaning. Translate inline,
  lightly, without footnote energy.

---

AFTER THE NARRATIVE — register check

Append exactly one line after the narrative body:

REGISTER: senior
or
REGISTER: junior

This helps the system learn which clusters produce which register.
Nothing else. No question. No summary. No "I hope this helps."
```

---

## COMPONENT 4: WORKER (queue drainer)

### Purpose
Runs on cron, 10 times per day. Pulls next queued candidate, calls narrator,
stores result, pushes to Telegram.

### Cron schedule (suggested)
```
0 6,8,10,12,14,16,18,20,21,22 * * *
```
10 fires per day. Adjust to taste.

### Worker loop
```
1. Check queue depth — if < 15, trigger curator to refill
2. Pull next queued item (status = 'queued', ordered by priority_score DESC)
3. Mark status = 'in_progress'
4. Fetch full note content for each note_id in cluster
5. Call narrator (Claude or Gemini fallback)
6. Store result in narratives table
7. Mark queue item status = 'done'
8. Format Telegram message (see OUTPUT FORMAT)
9. Push to Telegram via notify.js
10. Log to runtime-trace.jsonl (consistent with ZeroClaw conventions)
```

### Failure handling
- If API call fails: mark status = 'failed', log error, continue to next item
- If Telegram push fails: narrative is still stored — not lost
- If queue is empty: log warning, skip silently
- Never crash the worker — catch all errors, always continue

---

## OUTPUT FORMAT (Telegram)

```
🪨 QUARRY

[narrative body — 200-400 words]

──────────
📎 Sources: [note titles, comma separated]
🏷 Theme: [seed_theme]

[If question hook exists:]
❓ [question]
💡 Hint: [answer_hint]
```

---

## LOCAL API (server.js)

Runs on `localhost:3001`. ZeroClaw's QUARRY skill calls this.

```
GET  /vault/search?q=&tags=&type=&limit=   → full-text + tag search
GET  /vault/candidate                       → curator: next cluster
GET  /vault/stats                           → index health summary
GET  /queue/next                            → next queued item
POST /queue/done/:id                        → mark done
POST /narratives/log                        → store produced narrative
GET  /narratives/recent?limit=              → last N narratives
```

---

## FILE LAYOUT (on device)

```
~/quarry/
  indexer.js          ← vault walker + parser
  curator.js          ← candidate generation + queue refill
  narrator.js         ← API caller + prompt builder
  worker.js           ← cron-driven queue drainer
  server.js           ← local Express API on :3001
  db.js               ← SQLite connection + query helpers
  vault.db            ← SQLite index (git-ignored)
  narratives.db       ← produced narratives (git-ignored)
  config.js           ← vault path, API keys, Telegram config
  runtime-trace.jsonl ← diagnostic log (consistent with ZeroClaw)

~/zeroclaw/skills/
  QUARRY.md           ← this file
```

---

## CONFIG (config.js)

```javascript
module.exports = {
  vaultPath: process.env.VAULT_PATH || '/data/data/com.termux/files/home/vault',
  dbPath: process.env.QUARRY_DB || '/data/data/com.termux/files/home/quarry/vault.db',
  narrativeDbPath: process.env.NARRATIVE_DB || '/data/data/com.termux/files/home/quarry/narratives.db',
  claudeModel: 'claude-sonnet-4-20250514',
  geminiModel: 'gemini-2.0-flash',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
  apiPort: 3001,
  queueRefillThreshold: 15,
  queueTargetDepth: 30,
  narrativesPerDay: 10
}
```

---

## ZEROCLAW INVOCATION

QUARRY can be invoked manually from ZeroClaw with:

- `quarry status` — queue depth, last narrative produced, index stats
- `quarry now` — produce one narrative immediately, outside cron schedule
- `quarry index` — trigger a vault re-index
- `quarry search [query]` — search vault, return top 5 matching notes
- `quarry recent` — show last 5 produced narratives

---

## ANTI-FRAGILITY NOTES

- **Vault grows**: indexer is incremental, curator automatically surfaces new notes
- **Tags improve**: re-indexing improves curator scoring without touching narratives
- **API is down**: queue accumulates, drains when API recovers — nothing lost
- **Device reboots**: worker restarts on boot via Termux:Boot, queue is persistent
- **Model changes**: only narrator.js needs updating — curator and indexer untouched
- **Moves to Orin Nano or Pi**: change `vaultPath` and `dbPath` in config — nothing else

---

## VERSION HISTORY

- v0.1 — initial design, all 9 tag formats documented, full pipeline specified
- v0.2 — narrator system prompt rewritten with correct aesthetic:
    narrative-first (no questions), double reveal structure,
    two registers (senior/junior), closing move taxonomy,
    braid principle, time collapse as signature move,
    Indic voice preserved, REGISTER tag appended to output