# Plan: a Dictate shortcut that never waits

## Status
- 2026-12-09: #269 = R1-R7 (key tap thread, recording on AVCaptureSession so any picked mic works, slow-mic tip, Test dictation key in Settings → This Mac). #268 ports warm mic and pre-roll onto the new Recorder after this merges.

## Why
Morgan's shortcut felt late and sometimes did nothing (Mac app build 183, Dec 9). Read from his Mac:
the server and the paste were fast (key-up to text 160 to 460 ms), but his input was a Bose
Bluetooth headset. Each press made macOS switch it to its call mode, which stalled about 3 s and
then failed ("SetBluetoothAudioFormatAndWait … timed out", "iounit configuration changed > stopping
the engine"). The key tap ran on the main thread and started the mic inside its callback, so every
key on the Mac waited for that switch, and macOS can switch off a tap that answers late.

## Requirements
1. The key tap runs on its own thread; nothing it does waits for the main thread, except as in R3.
2. Hotkey presses, releases and other keys reach the dictation code on the main thread in the order
   they happened, with their own timestamps (the hold and double-tap rules are unchanged).
3. Esc and the send key still decide at once whether the front app gets them, on the tap's thread,
   from `TapArming`, which the main thread keeps current (recording, send ready, capturing). Esc
   is also kept while the dictation key is held, since a recording is starting. The tap never
   waits for the main thread, even for these keys.
   When the main thread had moved on and a swallowed key did nothing (a stale snapshot), the key
   is posted again so the front app still gets it, a moment late but never lost.
4. Ordinary typing never waits for the main thread.
5. (Dropped, Morgan Dec 9: his lid is closed, so the Mac's own mic is the wrong pick.) Instead, the
   first time a Bluetooth headset mic starts slowly, a one-line tip points to Settings → This Mac →
   Microphone for dictation.
6. A microphone picked in Settings records, whatever the Mac's sound output is. Recording uses
   AVCaptureSession, not AVAudioEngine: with a Bluetooth headset in call mode as the output, the
   engine got no audio from a Logitech BRIO or the MacBook mic (and first threw "Format mismatch");
   capture got all three, first audio in 140 to 250 ms. Start and stop run off the main thread.
7. Settings → This Mac has a "Test dictation key" section that shows, live, whether the key was
   seen, which mic started and how fast, and the words heard, with a box to dictate into.

## Tests
- R3: `Tests/DictateCoreTests/TapArmingTests.swift`.
- R2: every event goes to the main queue with `DispatchQueue.main.async`, in the order the tap saw it.
- R1, R4: the Mac app's own build; checked by hand on a Mac with a Bluetooth headset.
- R6: `HotsauceDictate --meeting-audio-probe 3 --dictation-mic --mic <UID>` on Morgan's Mac, per mic.
