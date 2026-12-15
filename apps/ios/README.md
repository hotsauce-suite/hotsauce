# Hotsauce for iPhone

Today opens natively. Connect it to see the next meeting and up to eight due tasks, join a meeting or complete a task. It uses the same limited phone key as Android widgets. Dictate is optional and uses a separate key. Disconnect both tabs to switch servers.

The Hotsauce iPhone app and its keyboard, **Hotsauce Dictate** (docs/PLAN-iphone-dictation.md,
slice 2). The keyboard's mic key types what you say at the cursor. An iPhone keyboard can't use the
microphone, so the app listens for it in the background and sends the recording to your Hotsauce
server with an iPhone's own key, which can only dictate.

- `HotsauceKit/`: the parts that need no phone (connect callback, server address, the transcribe
  request, audio, the keyboard ↔ app channel, spacing, recent dictations). `swift test` runs on
  a Mac or Linux.
- `App/`: the SwiftUI app (connect, listening, keyboard setup, recent dictations).
- `Keyboard/`: the keyboard extension.
- `project.yml`: `xcodegen generate` makes `Hotsauce.xcodeproj` (not committed).

## Building it yourself

It isn't on the App Store. Teams that want it build it with their own Apple Developer account
($99 a year) and hand it out through TestFlight:

1. Change the bundle IDs and app group in `project.yml` and `HotsauceKit/Sources/HotsauceKit/Channel.swift`
   (`work.hotsauce.app`, `group.work.hotsauce.app`) to your own, and register the app ID with
   App Groups in the Apple Developer site.
2. Make the app in App Store Connect, and a Team Key with the Admin role under Users and Access →
   Integrations.
3. In your fork, add the secrets `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`,
   `APP_STORE_CONNECT_KEY` (the .p8 file's text) and `APPLE_TEAM_ID`, then run the **iPhone app**
   workflow. It uploads to TestFlight and puts everyone on your App Store Connect team in an
   internal testers group, "Team".

On a Mac with Xcode, `xcodegen generate` then open `Hotsauce.xcodeproj` to run it on a phone.
