# Plan: One dictation pastes once on the Mac

## Status

- Built: R1 and R2, with tests (`PasteOnceTests`). The wiring compiles on the macOS CI job.
- Reported by a member (feedback item 6, 2026-12-12): dictating into a chat box and pressing Enter
  sent the message, then the same sentence appeared again in the box, written slightly differently
  ("hot sauce" sent, "Hot Sauce" left behind).

## Why it happened

The app pastes each dictation once: one recording, one write-up, one ⌘V. Two *different* write-ups
of the same sentence mean two recordings. Nothing stopped a second copy of the app from running (a
copy opened from the disk image or Downloads next to the one in Applications; only the old
Hearth names were cleared away). Each copy has its own key tap, so both record the same key press,
each sends it to be written up (the cleanup pass words it slightly differently each time) and each
pastes. The first copy's tap takes the send key, pastes and presses Return; the second copy's paste
lands after the message has gone, so it is left in the box.

## Requirements

R1. A dictation's words go in at most once, whichever path writes it up (stream, upload, the Mac's
own speech recognition after a failure, Retry). Today each path already delivers once; this is a
guard so a future path can't paste a dictation twice. Every dictation gets a number when it is sent and
the paste claims it; a second claim is refused. Test: `PasteOnceTests` (a finished dictation can't
paste twice, however many tries and in any order).

R2. Only one copy of the app runs. At launch, before the key tap starts: the copy in Applications
wins over one elsewhere, then the newer build (an old Hearth.app still running gives way to a new
Hotsauce.app, which then trashes it as before); between equals, the copy already running stays and
the new one brings it forward and quits. A copy still on its way out (a restart, an update, the
install script) gets 3 seconds to go first. Test: `PasteOnceTests` (`OneCopy.decide`).

## Not in scope

- Another dictation tool (macOS Dictation on the Globe key, Superwhisper, Wispr) listening to the
  same key would still type its own copy. That is the member's setup, not this app.
