# Plan: Dictate starts at once with AirPods

## Status
Built Dec 18 2026. Mac logic tested in DictateCore (`InputPolicyTests`), web in `dictationMic.test.ts`.
Needs a real-Mac check with AirPods (todo.md).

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

## Not done
- No "keep the mic ready" option (pending Morgan's answer, Q2 in the thread).
- Meeting recording still follows the Mac's default mic.
