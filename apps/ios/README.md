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

## Workspace

Choose Connect on Today or More → Connect workspace. Approve the listed permissions in your browser. The app stores a separate Keychain grant. Existing Today-only and keyboard keys retain their original limits. More → Disconnect workspace removes local access and attempts server revocation. Revoke iPhone Workspace in Settings → Connections if the phone was offline or lost.

Meetings and voice notes record natively with the iPhone microphone — including with the screen locked or in another app. Pause, Resume and Stop controls appear on the Lock Screen. Audio streams over the meeting socket with a 5-minute rolling buffer and automatic reconnect across network handoffs, and recovers cleanly from Bluetooth route changes or phone calls. Confirm consent before starting an in-person meeting.

## Remote alerts

Enable Push Notifications for the app identifier in Apple Developer, in addition to App Groups. Set APNS_TEAM_ID, APNS_KEY_ID and APNS_PRIVATE_KEY (the Apple Push Notifications service signing key) in your server secret manager. APNS_TOPIC defaults to work.hotsauce.app. Keep the APNs credential separate from the App Store Connect upload key. Rebuild the signed app and enable alerts in More. The app uses the development environment for Debug and production for TestFlight. Alerts omit event titles and guest details.

On a physical device, verify permission denial and re-enabling, a meeting reminder with the app closed, tapping the alert, and no more notifications after disconnect. Verify a short meeting with two consenting participants, a phone call interrupting recording, saving, and transcript playback as text. Confirm changes to a task and note appear on the web and that concurrent edits trigger a conflict.
