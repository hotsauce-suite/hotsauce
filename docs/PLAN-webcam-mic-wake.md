# Waking a webcam's microphone

## Status

Shipped in this PR. Found Dec 18 2026: on a Mac mini whose only microphone is an Insta360 webcam,
dictation heard nothing. The webcam sleeps (lens down, privacy mode) with its microphone muted,
and opening only the microphone doesn't wake it; it wakes when an app turns the camera on.

## What happens

Insta360 Link cameras go into privacy mode when no app has used them for a few seconds, and Link
Controller's **Mute in Privacy Mode** keeps the mic silent there. Dictation opens only the
microphone, so it got digital silence: "Connecting microphone…", then "Microphone is muted or
silent". Other webcams may behave the same way.

## Requirements

- W1 When a dictation's mic is connected by USB (or similar) and a plugged-in camera has the same
  name (ignoring words like "Microphone" and "Camera", and never a virtual camera), that camera
  is the mic's webcam. Never the Mac's own mic, a Bluetooth headset or a virtual device.
  (`WebcamMic.camera`)
- W2 If the webcam's mic is streaming digital silence (zeros) at 1.2 s after key-down, or has sent
  no audio at all by 2.5 s (while its mic session is running), the Mac app turns the webcam's
  camera on for the rest of that dictation and the overlay says "Waking your webcam's mic…". A
  webcam mic that is merely slow to start isn't woken early or falsely remembered. Frames are
  dropped as they arrive: nothing is shown, kept or sent. The camera goes off with the mic when
  the dictation ends. (`WebcamMic.shouldWake`, `Recorder.wakeIfSilent`, `Recorder.startWake`)
- W3 "No sound from the mic" waits 4 s after the camera comes on (a gimbal turning up takes a
  moment), and while macOS's Camera prompt is up (up to 60 s).
- W4 The first time, macOS asks for Camera permission (the Mac app already has the Camera
  entitlement, for Clips). If Camera is refused, the overlay says "Webcam mic is asleep: allow
  Camera for Hotsauce in System Settings" and nothing else changes.
- W5 A mic that started hearing only after its camera came on is remembered on this Mac (up to
  10). Its next dictations turn the camera on as the mic opens, without a hint, so the first
  words aren't lost. (`WebcamMic.remember`, `WebcamMic.needsWake`)

## Not done

- No setting to turn it off: it only acts on a webcam's mic that is silent, and turning the
  camera on is the only way such a webcam hears. If people ask, a "forget" in Settings → This
  Mac is the place.
- The web Dictate button (`getUserMedia` in the Mac app's window or a browser) and meeting
  recording are unchanged.
- The workaround without an update: in Insta360 Link Controller, Settings → Audio, turn off
  **Mute in Privacy Mode**.
