# Plan: "Try again as…" on Recent dictations (Mac app)

## Problem
Sometimes a dictation comes back a bit rougher than you wanted (you had Fast cleanup on, or you dictated rough bullet points when you really wanted **Write it out** shaped for Mail or Slack, or cleanup rewrote something and you wanted the exact words you spoke). Today, the only way to re-run it is to dictate the whole thing over again.

## Goal
Let members re-process any recent dictation on **Dictate → On this Mac** in one click without re-speaking it, updating the entry in place with easy switch-back and instant Copy/Paste.

## Requirements
- **R1 — Save `raw` transcript locally on new dictations (never audio):** `DictationRecord` in `HistoryStore` stores an optional `raw: String?` alongside final `text`. Existing `history.json` entries decode cleanly with `raw == nil`. Audio is never stored.
- **R2 — Update an entry in place with switch-back:** `HistoryStore.update(id:text:cleaned:)` updates `text`, `cleaned`, and `words` on the existing record while preserving `raw`. The first time a record is changed from its original text, it preserves `originalText` and `originalCleaned`; restoring back to `originalText` clears them. Never duplicates rows.
- **R3 — Server override on `POST /api/dictation/clean`:** Accept optional `cleanup: 'fast' | 'careful'` and `force: boolean`. When `force` or `cleanup` is set, run the requested mode (`clean` with Careful/Fast or `voice`) even if the member's default cleanup is Off or the short-utterance shortcut would normally skip the model, and skip double-counting Year in Review words when `force` is true.
- **R4 — Mac bridge & `Dictate → On this Mac` UI:**
  - `DictationsReply` includes optional `raw`, `originalText`, and `originalCleaned` per record.
  - `MacSettingsBridge` accepts `{ type: 'updateDictation', id, text, cleaned }` (strictly validated: valid UUID, non-empty string ≤ 40,000 chars, boolean `cleaned`), updates `HistoryStore`, refreshes the Mac window and emits `hotsauce:mac-dictations`.
  - Each row in **Recent dictations** gets a **Try again** menu offering:
    - **Clean up (Careful)** — runs `/api/dictation/clean` with `mode: 'clean'`, `cleanup: 'careful'`, `force: true`, sending `record.raw ?? record.text` and the row's `app` / `bundle`.
    - **Write it out** — runs `/api/dictation/clean` with `mode: 'voice'`, `force: true`, shaped for the row's `app` / `bundle`.
    - **As spoken** — shown when `record.raw` is present and differs from `record.text`; switches back to the raw transcript locally with no server call.
    - **Switch back** — shown when `record.originalText` is present and differs from `record.text`; restores what was originally pasted in one click.
  - Updating in place makes the row's **Copy** and **Paste** buttons immediately use the new text.
- **R5 — Graceful fallback:** Works for older records without `raw` (sends `record.text` for Clean up / Write it out; hides **As spoken**). Shows clear inline error if the server or Mac can't complete the retry.

## Verification
- Server unit tests (`apps/server/src/dictation/service.test.ts`): Careful override, `force: true` bypassing Off/skip and skipping word tally.
- Mac tests (`HistoryStoreTests.swift`, `DictationsReplyTests.swift`): `raw` persistence, backward-compatible decode, in-place `update` with `originalText` switch-back, strict `updateDictation` parsing.
- Web unit tests (`MacDictations.test.tsx`): Try again as Clean up (Careful), Write it out, As spoken, Switch back, Copy/Paste uses updated text, error states.
