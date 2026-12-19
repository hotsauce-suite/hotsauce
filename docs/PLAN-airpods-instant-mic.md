# Plan: Dictate starts at once with AirPods

## Status
Built Dec 18 2026. Mac logic tested in DictateCore (`InputPolicyTests`, `StereoCallModeTests`), web
in `dictationMic.test.ts`. Before numbers from Morgan's Mac (AirPods Pro 2, USB-C, macOS 27.2):
0.4–0.5 s to first sound through the AirPods mic (once 1.4 s to usable sound), about 0.07 s through
the built-in mic. After numbers: measured on his Mac once released (todo.md).
Independent review (Dec 18) found 14 issues in the first native cut; all but the adopted-session
note (13) are fixed and covered by R12–R14.

## Problem
With AirPods (or any Bluetooth headset) as the Mac's default mic, every dictation opened the
headset's mic, which makes macOS switch it into call mode first: 1 to 3 seconds before any audio,
and muffled music meanwhile. The three-minute warm mic hid this until #383 (0.113.6) retired it.

## Requirements
1. On "Mac's default", when the default input is Bluetooth, the Mac app dictates with the built-in
   mic while the lid is open. (`macsDefaultBluetoothHeadsetUsesBuiltInMicWithLidOpen`)
2. With the lid closed, it uses a USB mic (webcam) instead. (`…UsesUSBMicWithLidClosed`)
3. With no built-in (lid open) or USB mic, it uses the headset. (`…IsUsedWhenNoOtherMicCanOpen`)
4. A non-Bluetooth default, and a headset picked in Settings, are used as they are.
   (`macsDefaultNonBluetoothMicIsHonored`, `honorsExplicitBluetoothSelection`)
5. The web's Dictate buttons (Check-ins, Ask, comments) and Tasks' Ramble open the Mac's own mic
   when the default mic is a Bluetooth headset, read from device labels; a wired USB headset is kept;
   the default mic is opened if the picked one fails. (`dictationMic.test.ts`)
6. Settings → Dictate's microphone hint, the help page, STATUS and the UI guide say so.

### Stereo call mode for newer AirPods (Morgan yes, Dec 18)
7. A Bluetooth headset that publishes stereo call mode (`shsp`, `btfo` settable, not blocked by
   `shal`) is used on "Mac's default". (`macsDefaultStereoReadyHeadsetIsUsed`)
8. Before opening its mic: music mode → enter stereo call mode; already 48 kHz call mode → just hold;
   another app's plain call → leave alone; idle plain call mode → back to music, then enter;
   unsupported → open as is. (`StereoCallModeTests` step tests)
9. It goes back to music mode after 10 minutes without dictating, never mid-dictation.
   (`goesBackToMusicModeAfterTenQuietMinutes`)
10. Music volume and left/right balance come back as they were after each switch.
    (`putsMusicVolumeAndBalanceBack`)
11. It also goes back to music mode when the Mac sleeps and when the app quits, and a different
    headset releases the one held before. (Mac app wiring; real-Mac check in todo.md)
12. Timings record `headsetStep` (0 as is, 1 already ready, 2 switched now, 3 switch timed out)
    and `headsetMs`.
13. Ours at 24 kHz (music was playing at the switch) goes up to 48 kHz on a later dictation once
    nothing plays. (`upgradesOurOwnLowStereoOnceNothingPlays`)
14. The quiet-spell release waits while another app has the headset's mic open (retries every
    30 s); volume changes made while held carry back to music mode; a call mode left by a crash or
    force-quit is put right at the next launch.

## Not done
- The web can't do stereo call mode: browsers keep using the Mac's own mic for any Bluetooth headset.
- Meeting recording still follows the Mac's default mic.
- No device-gone listener: if the AirPods disconnect while held, the keeper is re-made at the next
  dictation and released at the next release (Core Audio stops a dead device's IO itself).
- While held, other apps can see the AirPods mic as in use, and it may keep the Mac from idle
  sleep (check `pmset -g assertions` on a real Mac). The hold lasts at most 10 quiet minutes.
- A 48 kHz call mode another app set up is adopted and later released by us.
