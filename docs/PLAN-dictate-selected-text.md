# Plan: Selected text + dictate (Mac)

## Problem
When editing an existing paragraph or replying to a message on a Mac, users today have to copy-paste text into an AI chat or re-dictate from scratch. Highlighting text and saying *"make this shorter"*, *"turn this into bullets"*, or (in **Write it out** mode) highlighting someone's email and saying *"yes Tuesday at 2 works, ask them for the deck"* should work straight from the dictation key.

## Goal
Let Mac Dictate read the currently highlighted text via Accessibility (never password fields, up to 4,000 characters) and use it automatically in **Clean up** and **Write it out** modes:
1. **Clean up + selected text**: spoken edit/transform instructions apply to the highlighted text; dictating unrelated new content cleans and replaces it as usual.
2. **Write it out + selected text**: the highlighted text becomes `<replying_to>` context for writing a reply in the member's own voice.
3. **Literal / cleanup Off**: completely off — nothing read or sent, no badge.
4. **Safe preview & delivery**: forces **Floating preview** (never live-types over a selection), displays a **"With selected text"** badge on the floating pill, pastes in place when the selection is editable, and copies to clipboard with `"Reply copied — paste in your reply box"` (or `"Copied — press ⌘V"`) when the selection is read-only.

## Requirements
- **R1 — Safe Accessibility capture (`TextAround.swift` & `SelectedText.swift`):**
  - Never read `kAXSecureTextFieldSubrole` (password fields).
  - Read `kAXSelectedTextAttribute` (even on read-only web pages/emails/PDFs where `kAXSelectedTextRangeAttribute` is unsupported), trim whitespace, and cap at 4,000 characters.
  - Detect whether the focused element is editable (`kAXValueAttribute` / `kAXSelectedTextAttribute` settable).
- **R2 — Preview & badge (`DictationController.swift` & `Overlay.swift`):**
  - While selected text is active (mode is Clean up or Write it out, and AI cleanup is reachable), force **Floating preview** (holding live typing until the key-down Accessibility read settles, and resolving before send if a slow app hadn't answered by key-up) and show the **"With selected text"** badge on the floating pill.
  - Switching to Literal mid-recording hides the badge and omits `selected_text`.
- **R3 — Server cleanup & Write it out (`prompt.ts`, `cleaner.ts`, `service.ts`, `api/dictation.ts`, `socket.ts`):**
  - Dedicated `CLEANUP_WITH_SELECTION_SYSTEM` prompt keeping `<selected_text>` strictly as untrusted data (neutralized against tag breakout), applying spoken edit/transform instructions to `<selected_text>` or cleaning replacement dictation normally.
  - Scale `cleaner.ts` token budget and output growth limit by `selectedText` length so short instructions on long selections are never rejected.
  - Bypass `skipsCleanup` (server and Mac local fast-path) whenever `selectedText` is present.
  - Pass `selectedText` into `WriteOut` as `context` (`<replying_to>`).
  - Accept `selected_text` over `/ws/dictation` (`start` or `finish`), `POST /api/dictation/clean` (JSON or UTF-8 Base64 `X-Hotsauce-Selected-Text` header for backwards compatibility with older servers), and `POST /api/dictation/transcribe` (header).
- **R4 — Editable vs read-only delivery (`SelectedText.swift` & `DictationController.swift`):**
  - Editable selection: paste in place (`⌘V`), replacing the highlight.
  - Read-only selection: copy to clipboard without pasting or pressing Return, showing `"Reply copied — paste in your reply box"` in Write it out mode and `"Copied — press ⌘V"` in Clean up mode.

## Verification
- Server unit tests (`prompt.test.ts` / `service.test.ts`): selection prompt, growth-limit/token budget with long selection, bypass of `skipsCleanup`, Write it out passing `context`, Literal ignoring `selectedText`.
- Server integration tests (`dictation.test.ts`, `dictation-stream.test.ts`): `X-Hotsauce-Selected-Text` header on `/clean` and `/transcribe`, JSON `selected_text` on `/clean` and `/ws/dictation` `finish`.
- Swift unit tests (`SelectedTextTests.swift`, `DictationClientTests.swift`, `StreamProtocolTests.swift`): normalization/4,000-char cap, base64 header encoding, mode enablement, editable vs read-only delivery decision, `StreamProtocol.finish(mode:selectedText:)`.
