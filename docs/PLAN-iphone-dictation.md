# Plan: Hotsauce dictation on iPhone

**Status:** Dec 11, 2026. Slice 1 (Shortcut dictation) being built. Slice 2 (the keyboard app)
waits on an Apple Developer account for TestFlight.

An iPhone user wants Hotsauce dictation in place of Granola's iPhone voice typing. A full native
Hotsauce app isn't needed. iOS keyboards can't use the microphone, so dictation keyboards (Granola,
Wispr Flow) pair a keyboard with a small app that holds the microphone. The server already writes
up a phone recording (`POST /api/dictation/transcribe` takes `audio/mp4`) with the member's word
lists and cleanup choice.

## Decisions (Morgan, Dec 11: "yes" to all, TestFlight only)

1. Two steps: an Apple Shortcuts version now (no App Store, nothing paid), then a small iPhone app
   whose main part is a dictation keyboard.
2. The app reaches testers through TestFlight only, never the App Store. Internal testers, so no
   App Review. It needs an Apple Developer account (individual, $99 a year).
3. The first app is small: the keyboard (mic button, text at the cursor, word lists, the member's
   cleanup choice) and a host app (browser sign-in, keyboard setup, recent dictations). Voice
   notes, widgets and per-app styles come later.
4. It lives in this repository, works with any Hotsauce server, and GitHub builds it.
5. The app is called Hotsauce; its keyboard is listed as Hotsauce Dictate.

The Action Button is on iPhone 15 Pro and newer only. Back Tap (Settings → Accessibility → Touch →
Back Tap) runs a shortcut on any iPhone from the 8 on, so the steps offer both, plus Control Center
and the Home Screen.

## Slice 1: dictation through Apple Shortcuts

A shortcut records, sends the recording to the member's server with an iPhone's own key, and puts
the written-up text on the clipboard.

### Requirements (each maps to a test)

1. A signed-in member can connect an iPhone for dictation: `POST /api/dictation/devices` with
   `kind: "iphone"` returns its key once. It is a Dictate key (`hdt_`), never a phone widget key.
2. An iPhone's key can only dictate, read the member's cleanup choice and disconnect itself. It
   sits in plain text in a shortcut that syncs through iCloud, so unlike a Mac's key it can't read
   or change the word lists. Anything else is refused with 401, and it can't open the live
   dictation stream (a Mac's job).
3. A recording sent as `audio/x-m4a` or `audio/m4a` (what Shortcuts sends for Record Audio) is
   taken as `audio/mp4`.
4. "On this Mac only" never refuses an iPhone's recording: it is about Macs. A Mac's recording is
   still refused.
5. `GET /api/dictation/devices?kind=iphone` lists the member's iPhones; Disconnect revokes one,
   after which its key is refused.
6. Settings → Apps → **iPhone dictation** connects an iPhone (the key shown once, with Copy, and
   the server address with Copy), walks through making the shortcut and putting it on Back Tap,
   the Action Button or Control Center, and lists connected iPhones with Disconnect.
7. The UI guide (`docs/ui-guide/phone.md`, `dictate.md`), the help center and `docs/STATUS.md`
   describe it.

## Slice 2: the Hotsauce iPhone app (after the Apple account)

Not started. Outline: `apps/ios` (SwiftUI host app + keyboard extension sharing an App Group),
sign-in through the browser like the Mac app, keyboard asks the host app to record (opening it the
first time, then from the keyboard), the same iPhone key and routes as slice 1, built and sent to
TestFlight by `.github/workflows/ios-app.yml` with an App Store Connect API key.
