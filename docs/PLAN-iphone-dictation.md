# Plan: Hotsauce dictation on iPhone

**Status:** Dec 12, 2026. Slice 1 (Shortcut dictation) shipped in 0.92.0. Slice 2 (the keyboard
app, `apps/ios`) is built; its first TestFlight build waits on the App Store Connect key secrets
and the app record in App Store Connect. Not yet checked on a real iPhone.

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

## Slice 2: the Hotsauce iPhone app

A keyboard, **Hotsauce Dictate**, with a microphone key, and a small app, **Hotsauce**, that holds
the microphone for it. An iPhone keyboard can't use the microphone itself, so it works the way
Granola and Wispr Flow do: the first time, the keyboard opens the app, which starts listening in
the background; after that the keyboard asks it to record, and the text comes back to the keyboard,
which types it where the cursor is. TestFlight only, with Rajiv as an internal tester.

### How it fits together

- `apps/ios/project.yml` (XcodeGen) makes `Hotsauce.xcodeproj`: the app (`work.hotsauce.app`) and
  the keyboard extension (`work.hotsauce.app.keyboard`), sharing the App Group
  `group.work.hotsauce.app`. The URL scheme is `hotsauce://`.
- `apps/ios/HotsauceKit` is a Swift package with everything that can be tested without a phone:
  the connect callback, server addresses, the transcribe request, WAV and resampling, the
  keyboard ↔ app channel, spacing, and the recent-dictations list. `swift test` runs it on a Mac
  runner.
- Connecting: the app asks for the server address, checks it with `/api/health`, and opens
  `<server>/phone/connect?app=ios&state=<nonce>` in a browser sheet (`ASWebAuthenticationSession`).
  The member signs in and approves; the page sends back `hotsauce://connect?state=…&token=hdt_…`.
  The key is an iPhone key (slice 1's kind), kept in the app's Keychain; the keyboard never sees
  it. It can only dictate.
- Keyboard ↔ app: App Group defaults hold the app's state (idle, listening, working, a result with
  its request id, an error) and a heartbeat; Darwin notifications say "start", "stop", "cancel" and
  "changed". A heartbeat older than a few seconds means the app isn't listening any more, and the
  mic key opens it again.
- The app records with `AVAudioEngine` while an audio session keeps it alive in the background,
  sends 16 kHz mono WAV to `POST /api/dictation/transcribe` with the member's cleanup choice
  (Clean up or Literal), and stops listening after five idle minutes.
- `.github/workflows/ios-app.yml`: pull requests that touch `apps/ios` get `swift test` and an
  unsigned simulator build. After each Release on main it archives, signs in the cloud with the App
  Store Connect API key (`APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`,
  `APP_STORE_CONNECT_KEY`, `APPLE_TEAM_ID`) and uploads to TestFlight; with no key it skips that
  step and says so. The version is `HOTSAUCE_VERSION`; the build number is the run number.

### Requirements (each maps to a test)

I1. `/phone/connect?app=ios` asks "Let this iPhone dictate?", connects an iPhone key (never a
    phone widget key) and sends `hotsauce://connect?state=…&token=…` back; Not now sends
    `declined=1`. (Web test.)
I2. The app takes a connect callback only with the state it sent and a well-formed `hdt_` key;
    anything else is refused. (`ConnectCallbackTests`)
I3. A server address is cleaned to its origin; only https (http for localhost) is accepted; the
    health check reads the product name. (`ServerTests`)
I4. A dictation is sent as WAV with the key and the cleanup choice; a 401 means "connect again",
    a 5xx or a lost connection can be retried, and the result's text comes back. (`TranscribeTests`)
I5. Audio at any sample rate becomes 16 kHz mono 16-bit WAV. (`AudioTests`)
I6. The channel: a result reaches the keyboard once, only for the request it sent; a stale
    heartbeat means the app must be opened. (`ChannelTests`)
I7. Inserted text gets a space or a capital when the text before the cursor needs one, and no
    double spaces. (`SpacingTests`)
I8. Recent dictations keep the newest 50, text only, and can be cleared. (`HistoryTests`)
I9. Pull requests build the app and keyboard for the simulator, unsigned. (CI job)
I10. After a release, GitHub sends a signed build to TestFlight when the key exists, and skips
     cleanly when it doesn't. (CI job)
I11. The help center, the UI guide and `docs/STATUS.md` describe the app.

Known limit: any iPhone app can claim the `hotsauce://` scheme, so a page approved in Safari could
hand the key to an impostor app on the same phone. The key can only dictate, and it takes both such
an app and the member tapping Allow; a code-exchange step (the page returns a one-time code, the
app trades it with a secret it kept) would close it if the key ever grows.

Real-phone checks (Rajiv's or Morgan's): the keyboard appears in Settings, the mic key opens the
app the first time, later dictations type at the cursor without leaving the app being typed in.
