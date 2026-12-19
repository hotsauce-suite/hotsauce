# Plan: Pause and resume mid-dictation (Mac)

## Problem
During a long hands-free dictation on a Mac (double-tapping the dictation key or starting via `hotsauce://dictate/start`), if someone walks up, you need to check another tab, or you want to gather your thought, your only choices today are to finish early (and split the thought into two pastes) or cancel and lose what you already spoke.

## Goal
Let Mac users pause and resume a hands-free dictation without stealing focus or changing any existing keyboard shortcuts:
1. A clickable **Pause / Resume** button on the floating dictation pill while hands-free (without stealing focus from the target app).
2. A `hotsauce://dictate/pause` URL link (for Apple Shortcuts, Raycast, or Stream Deck) that toggles pause/resume during a hands-free dictation.
3. While paused, release the microphone hardware immediately, restore other apps' audio volume, pause the recording time limit and server idle timeout, and keep all already-captured audio and live captions intact.
4. Resuming re-opens the microphone and continues appending to the same recording; finishing (via the dictation key, Send key, or link) joins everything into one clean dictation.

## Requirements
- **R1 — State machine (`HotkeyStateMachine` & `DictateLink`):**
  - Add `.paused` state and `.pause` / `.resume` actions on `HotkeyAction`.
  - `togglePause()` transitions `.handsFree → .paused` (`.pause`) and `.paused → .handsFree` (`.resume`); no-op in `.idle`, `.holding`, or `.awaitingSecondTap`.
  - Existing keys stay untouched: while `.paused`, pressing the dictation key finishes (`.finish`), Esc cancels (`.cancel`), regular typing does nothing (`.none`), and the Send key (Space by default) is disarmed on the tap so typing or scrolling in another tab while paused never accidentally ends the dictation.
  - `DictateLink.pause` (`hotsauce://dictate/pause`) calls `togglePause()`. `/stop`, `/toggle`, and `/cancel` continue to finish or cancel while paused.
- **R2 — Mic release, volume restore, and seamless buffer preservation (`Recorder` & `DictationController`):**
  - `Recorder.pause()` flushes the resampler tail into `samples`, bumps generation, stops `AVCaptureSession` (releasing the mic hardware so the macOS orange mic indicator turns off), and preserves all accumulated `samples` and `peak`.
  - `Recorder.resume(lidClosed:)` re-resolves and re-opens the mic appending into the same `samples` buffer. If reopening the mic fails (e.g. unplugged while paused), stay paused and show the error so already-spoken audio is never lost.
  - While paused, restore `OutputVolume`, pause `maxTimer` (saving remaining recording seconds), pause `SilenceWatch`, release Hotsauce music hold, and stop `edgeGlow`. On resume, re-quiet volume, resume `maxTimer` with remaining seconds, and resume glow.
- **R3 — Floating pill UI (`Overlay`):**
  - Hands-free recordings show a clickable Pause button on the floating pill (via `FirstClickOverlayHostingView`, never stealing focus).
  - When paused, the pill displays a **Paused** indicator, keeps any live captions visible, and shows a clickable **Resume** button alongside the mode badge.
- **R4 — Streaming protocol (`/ws/dictation` & `DictationStream`):**
  - `StreamProtocol.pause` (`{"type":"pause"}`) and `StreamProtocol.resume` (`{"type":"resume"}`).
  - Server `/ws/dictation` pauses the 20 s idle timeout while paused (capped at a 10-minute pause timeout), ignores late binary frames while paused, keeps Deepgram alive via its existing 5 s `KeepAlive`, resumes the idle timeout on `resume`, and handles `finish` or `cancel` cleanly while paused.

## Verification
- Swift unit tests (`HotkeyTests.swift`, `DictateLinkTests.swift`, `StreamProtocolTests.swift`): pause/resume transitions, keys while paused, `hotsauce://dictate/pause`, protocol JSON.
- Server integration tests (`apps/server/test/integration/dictation-stream.test.ts`): pausing past the idle timeout keeps the stream alive, resuming streams more audio and returns the combined result, and finishing while paused flushes and returns cleanly.
