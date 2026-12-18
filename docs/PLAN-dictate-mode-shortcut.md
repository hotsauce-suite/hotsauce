# Plan: One-off Write it out shortcut & auto-revert

## Problem
Switching Dictate's mode (e.g., from **Clean up** to **Write it out** for one Slack reply or email) currently changes the permanent Mac setting. People routinely forget to switch it back, so their next three dictations accidentally get rewritten—or they have to open Settings or the menu bar twice for a single message.

## Goal
1. Let Mac users optionally assign a second modifier key (**Write it out key**, off by default) to hold or double-tap for a single **Write it out** dictation without ever changing their default mode.
2. Make quick mode switches from the Mac menu bar or clicking the mode badge on the floating pill apply to the **next dictation only**, automatically snapping back to the Settings default afterward, while **Settings → This Mac** sets the permanent default.

## Requirements
- **R1 — Optional Write it out key (`writeOutHotkey: Hotkey?`):**
  - Stored in Mac `Settings` (`UserDefaults["writeOutHotkey"]`), `nil` (Off) by default.
  - Configurable in **Settings → Dictate → On this Mac → Write it out key** (Off, or any of the 5 modifier keys other than the main **Dictation shortcut**).
  - Changing **Dictation shortcut** to match `writeOutHotkey` automatically resets `writeOutHotkey` to Off so the two keys never collide.
  - Monitored on `HotkeyMonitor`'s dedicated tap thread alongside the main hotkey; supports both hold-to-talk and double-tap hands-free, Esc cancel, Send key, and `shiftSends` (using the active trigger key so `rightShift` as Write it out key doesn't self-trigger Shift-to-Send).
- **R2 — One-off mode auto-revert (`ModeOverride`):**
  - **Settings → Dictate → On this Mac → Mode** sets the permanent default (`settings.mode`) and clears any pending one-off override.
  - Choosing a mode in the Mac menu bar **Mode** submenu sets a one-off override for the next dictation only (with a checkmark showing the active next mode and a clear label when an override is armed).
  - Clicking the mode badge on the floating pill during recording switches the mode for this dictation only without stealing focus (`NonActivatingPanel` with `ignoresMouseEvents = false`).
  - Once that dictation finishes or is explicitly cancelled (Esc / stop), the one-off override clears and reverts to `settings.mode`.
  - Short taps (< 300 ms, e.g. the first tap of a hands-free double-tap) and cancelled modifier chords (`⌥E`) do **not** prematurely consume an armed menu-bar one-off override.
- **R3 — Mid-recording mode switch over `/ws/dictation`:**
  - `Control` `finish` messages accept an optional `mode?: 'clean' | 'literal' | 'voice'`. If the mode changed mid-recording, the server uses the final mode and discards any stale speculation from the previous mode.

## Verification
- Server integration tests (`apps/server/test/integration/dictation-stream.test.ts`): `finish` with updated `mode` overrides initial `start.mode` and drops stale speculation.
- Swift unit tests (`ModeOverrideTests.swift`, `MacSettingsBridgeTests.swift`, `StreamProtocolTests.swift`): one-off mode lifecycle, double-tap & chord preservation, badge cycling, `writeOutHotkey` bridge parsing and collision clearing.
- Web unit tests (`macSettings.test.ts`, `ToolsPages.test.tsx`): **Write it out key** selector, excluding main hotkey, hiding on older Mac apps, Mode hint explaining default vs next-dictation-only.
