# Live dictation (real-time words as you speak)

## Status
Implemented on `feat/live-dictation` (2026-12-16): server live partial forwarding + browser session auth on `/ws/dictation`, Gemini-style inline grey live dictation in Hotsauce web inputs (Ask, Check-ins, Comments), and a Mac app setting choosing between **Floating preview** (default), **Live typing**, and **Off**.

## Requirements
- **R1. Live streaming on `/ws/dictation`:** When `{ type: 'start', ..., live: true }` is sent, the server forwards Deepgram’s finalized and in-progress words in real time as `{ type: 'partial', text, interim }` while preserving backward compatibility when `live` is omitted.
- **R2. Browser session auth on `/ws/dictation`:** Signed-in web members can open `/ws/dictation` with a Clerk session JWT or dev user (never phone/API tokens), without triggering the Mac-only `"On this Mac only"` refusal.
- **R3. Inline grey live text in Hotsauce web boxes:** Ask (`AssistantPanel`), Check-ins (`CheckinPage`), and Comments (`Conversation`) stream audio over `/ws/dictation`, show live words in muted grey right at the cursor via `LiveDictateField` without mutating the underlying draft, show an active red/ember mic button while dictating, cancel cleanly on `Escape`, and swap in the final cleaned text at the cursor on stop (falling back to HTTP upload if streaming isn’t available).
- **R4. Mac app user choice (`Settings → This Mac → Live text while dictating`):**
  - **Floating preview** (default): shows settled words in white and in-progress words in grey in the non-activating floating bar (`Overlay.swift`), then pastes the cleaned text once when you stop.
  - **Live typing**: types each settled phrase directly into the focused app via Unicode `CGEvent`s (`Inserter.typeLive`) without touching the clipboard, shows grey in-progress words in the pill, appends only the untyped tail on finish, and falls back to **Floating preview** for **Write it out** mode or if the member switches apps mid-dictation.
  - **Off**: shows only the sound meter while speaking, then pastes at the end.
- **R5. Offline / on-device live preview:** When dictating on-device on a Mac with Speech Recognition already authorized, `LiveAppleSpeech` feeds live buffers to show real-time captions while recording.
- **R6. Demo parity:** `demo.hotsauce.work` mocks `/ws/dictation` via MSW `ws.link` so live grey words stream in the demo too.
