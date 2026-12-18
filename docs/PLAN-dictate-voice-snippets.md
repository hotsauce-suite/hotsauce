# Plan: Voice Snippets (personal and team)

## Status
Implemented (2026-12-18). Approved by Morgan (Round 2 Q5, "yes to all"): My snippets and Team snippets right beside My words and Team words on the Dictate page, supporting multi-line text and links, expanding automatically inline or standalone across Mac (online & offline), web, and iPhone, with personal winning over team on a clash.

## Why
Teammates repeatedly dictate the same links, addresses, and short templates (e.g., booking links, office address, support links, email sign-offs). "Also heard as" fixes spelling of a word, while Snippets expand a short spoken trigger phrase into a full single- or multi-line block of text.

## Requirements
- **R1. Additive storage (`dictation.sqlite`):** Add `dictation_snippets (scope, trigger_key, trigger, expansion, position)` via `CREATE TABLE IF NOT EXISTS` in `MIGRATIONS` (no destructive changes). At most 100 snippets per list, trigger up to 80 chars (single-line, no angle brackets), expansion up to 2,000 chars (multi-line allowed). Deduplicated case-insensitively in JS (`trigger_key`), never relying on SQLite `lower()`.
- **R2. API:**
  - `GET /api/dictation/words` includes `snippets: { mine, team }` and a flat personal-first `snippetList: DictationSnippet[]` (deduplicated case-insensitively so personal wins on a clash).
  - `PUT /api/dictation/snippets` (web session) replaces `mine` or `team` snippets and logs team edits by email.
- **R3. Expansion rule (server + Mac offline parity):** `applySnippets(text, snippets)` runs after `applyFixes`, matching whole-phrase trigger boundaries case-insensitively, longest trigger first, in one pass (never chaining). When a snippet is the entire utterance (with optional trailing period/comma from ASR) or ends with a URL, newline, or terminal punctuation, a stray trailing `.` tacked onto the trigger is stripped cleanly. Triggers are also passed in the cleanup dictionary so LLM cleanup keeps trigger phrases intact before deterministic expansion.
- **R4. Mac offline & live support (`DictateCore` + `HotsauceDictate`):** Cache `snippetList` in `UserDefaults` (`Snippets.swift`), apply `Snippets.apply` on offline/direct dictations and live-typing chunks, and clear on disconnect.
- **R5. Web UI & Demo:** Add `#snippets` section (**Snippets** — **My snippets** & **Team snippets**) below **Words** on `/dictate` and link it in `DictateSidebar`. Support adding, editing, and removing snippets with multi-line text, with a clear hint to pick distinct phrases like "my booking link". Wire MSW demo handlers with sample snippets.
- **R6. Docs & UI guide:** Update `docs/STATUS.md` and `docs/ui-guide/dictate.md`, and refresh `uiGuide.test.ts`.
