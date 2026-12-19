# Plan: Mute just my mic during a live call

## Status
Implemented (2026-12-18). Approved by Morgan (Round 2 Q8, "yes to all"): Mute mic button beside Pause with `⌥⌘M`, shown for Mac and Meet-tab calls, clear "Mic muted — still recording others" banner, silencing only the member's voice with zero timestamp drift.

## Why
During a video call or in-person room conversation, a member sometimes needs to say something off-record to a teammate beside them without pausing transcription of the remote call. Pausing stops both tracks (`me` and `them`); muting only `me` keeps capturing the other side while sending zero voice audio from the member's microphone.

## Requirements
- **R1. Silence `me` without timeline drift:** Both `startRecorder` (Meet tab) and `frameRecorder` (Mac app) implement `setMicMuted(muted: boolean)`. While muted and unpaused, `me` frames are replaced with same-length zero-filled PCM16 buffers (and browser `me` MediaStreamTracks are disabled with `track.enabled = false`), while `them` frames pass untouched. Timestamps stay byte-locked across both tracks and zero voice bytes leave the device.
- **R2. Controller state:** `LiveMeeting` exposes `setMicMuted(muted)` and `toggleMicMuted()`, updates `LiveSnapshot.micMuted`, preserves mute state across `pause()` / `resume()`, and resets `micMuted` to `false` when attaching a `mic-only` capture.
- **R3. Toolbar control & shortcut:** `LiveMeeting` shows a **Mute mic** / **Unmute mic** button beside **Pause** whenever capturing both tracks (`mac` or `meet-tab`) and the meeting hasn't ended (hidden in `mic-only` mode). `⌥⌘M` (`recording.muteMic` in `keyboard/catalog.ts`) toggles it.
- **R4. Clear visual indicators:** While `micMuted` is active and recording, the live page shows a **"Mic muted — still recording others."** banner with an **Unmute mic** action, and the persistent top `RecordingIndicator` strip (when navigating elsewhere in Hotsauce) shows **Mic muted**.
- **R5. Docs & UI guide:** Update `docs/STATUS.md` and `docs/ui-guide/meetings.md` (and refresh `uiGuide.test.ts`).
