# Dictate: learnings

## Models and the cleanup choice (Nov 2026, docs/PLAN-dictate-models.md)

- Dictation has four ways in: the upload (`/transcribe`), the stream (`/ws/dictation`, which
  starts cleanups early in pauses through `speculate`), the web's own dictation (Check-ins,
  `DictateButton`), and Tasks' Ramble (`hear()`, no cleanup at all). A per-member setting that
  changes the cleanup belongs in `Dictation` itself (`#modeFor`, `#clean`), where all of them meet,
  not in the routes.
- The Mac already sends `mode=clean|literal` from its own menu. A member's server-side "Off" is
  applied on top of it: a literal request stays literal, and Off makes a clean one literal.
- Member state that can't be rebuilt from Git goes in `dictation.sqlite` beside the word lists.
  Add a migration at the end of `MIGRATIONS`. `schema_version` is never lowered, so a rollback
  just leaves an unused table behind.
- A radio group that saves on change must not disable itself while saving. Arrow keys change
  the selection, and a disabled radio drops the keyboard's focus to the page. Update optimistically
  and let the newest pick win.
- Show "off" for a model the server can't run (no AI key), the way Speech already says
  "Off (no Deepgram key)". Otherwise the page names a model that never runs.
- A privacy choice the Mac must honour ("keep my audio on this Mac") can't wait for a network
  answer to decide. The Mac remembers the last known choice per connection, and when it doesn't
  know yet it keeps the audio on the Mac. The server also refuses a Mac's audio when the choice is
  set, so an older app fails safe rather than sending it.
- "Tidy the text" sends words off the Mac, so Cleanup Off (or no AI key) must mean nothing at all
  is sent, not a literal cleanup on the server. Retry paths count too: the first review found a
  Retry that re-uploaded the audio.
- Swift Testing can't nest `#require` inside `#require` ("recursive expansion of macro") and the
  error shows only on the macOS CI job, never on Linux. Bind the inner value with `let` first.
- Two groups of radios saving through one endpoint each need their own "newest pick" counter, or
  a late answer for one group hides a failed save in the other.

## Punctuation and "also heard as" (Nov 2026, PR #242)

- "Punctuation is bad for one person" was the short-dictation shortcut, not the model: dictations
  of 40 words or fewer with no cue words skip the cleanup and paste Deepgram's punctuation, which
  comes from pauses. Check `skipsCleanup` before blaming the speech model or the mic.
- A dot is not a full stop inside "hotsauce.work" or "3.5": test for `\.(?=\s|$)`.
- SQLite's `lower()` folds ASCII only. Never join a JS-lowercased key against `lower(column)`;
  match in JS (a reviewer caught "Óscar" silently losing its spellings).
- A migration that every dictation depends on should use `CREATE TABLE IF NOT EXISTS`: when two
  open PRs both append to `MIGRATIONS`, the second to deploy can otherwise be skipped.
- The full `pnpm test` takes over 10 minutes in a cloud container; run the touched areas locally
  and let CI run the whole suite. e2e needs `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium` there.
- Sounds shared by the web and the Mac are cheapest as one small tone table synthesized on each
  side (no audio files). A test parses the Swift file so the two tables can't drift. Seeded noise
  must use arithmetic that stays exact in a JS double: Park–Miller (`* 16807 % 2147483647`) does,
  a 64-bit LCG doesn't.
- Hands-free starts with a double tap, so a start sound played on key-down fires for taps that
  never become dictations. Play it after the minimum hold, and play stop/cancel only if start
  played.
- Lowering other apps' sound: save the volume you set and put the original back only if the
  current volume is still the one you set (the member may have changed it). Persist it so a crash
  mid-dictation is undone at the next launch.
- Pressing Return after a paste must check the front app is still the one the dictation started
  in, or a "send" lands as a stray Return in whatever app the member switched to.
- A settings-search test that collects labels from the page must wait for sections that load from
  the server, not only for the Mac's reply.
- A `send: Bool` parameter shadows a `send(...)` method inside that function, and the error
  ("cannot call value of non-function type 'Bool'") shows only on the macOS job. Call `self.send`.
- A send key is pressed while the last word is still being said, unlike letting go of a held key
  (people stop talking first). Stopping the mic at once cut that word off; keep listening ~0.5 s
  after the send key (`SendKey.tailSeconds`, `SEND_TAIL_MS`, kept equal by a test).
- DictateCore's pure logic can be tested on Linux before the macOS job runs: install a Linux Swift
  toolchain and build a scratch package that symlinks the Foundation-only sources. It needs a
  small shim (`@_exported import FoundationNetworking`, plus stand-ins for `CFGetTypeID`) and
  leaves out the files that import AppKit or CoreGraphics. That turns a 30-minute macOS queue
  into a few seconds.
- Shared fixture cases (`Tests/fixtures/smart-spacing.json`, read by both `swift test` and
  vitest) keep the Mac and web versions of the same rule from drifting apart.
- Writing TS that holds ` `/` ` escapes through a heredoc or a file tool can turn them
  into the raw characters, and the parser then reads them as line breaks. Run
  `grep -c $' '` after writing such a file.
- Lowercasing the first word in mid-sentence breaks names. Keep acronyms (any capital after the
  first letter), "I", days and months, and every phrase on the word lists (multi-word ones too).
- A warm mic's pre-roll must reach the stream as well as the WAV, and it must arrive before the
  first live block. Send it under the same lock as the tap.
- Count the loudest level in the recorder's tap, under its lock, rather than on main. The last
  blocks of a short "yes" are still queued for main when the key comes up.
- A page in the app's WebView can navigate to the app's own URL scheme. A link that starts the
  microphone must only be accepted from the Apple Event path, never from the WebView.
- A list import must only add. Use the server's `{add}` edit and re-plan against fresh lists,
  or a whole-list PUT from a stale page deletes a teammate's words.
- The landing page's app cards come from `site/public/apps.json`. Edit that file and run
  `node site/sync-apps.mjs`, never `index.html` directly (a site test compares them).
- Accessibility reads of another app can block for their whole timeout. Keep them off the main
  thread, where the hotkey's event tap runs: use `Task.detached`, which stays off the main actor
  whatever the module's default isolation (a plain `nonisolated async` func runs on the caller's
  actor under Swift 6.2's defaults).

## Slow or dead shortcut: read the Mac before guessing (Dec 9)
- The app keeps its last 20 timings in `defaults read dev.hotsauce.dictate timings` and logs them
  under subsystem `dev.hotsauce.dictate`. A Remote Control session that only reads those, plus
  `log show` for Core Audio, found the cause in minutes; the code alone pointed at the wrong build.
- A Bluetooth headset as input (Bose, AirPods) makes macOS switch it to call mode on every mic
  start. That can stall about 3 s and fail ("SetBluetoothAudioFormatAndWait … timed out",
  "iounit configuration changed > stopping the engine"), and those presses save no timing at all.
- The CGEventTap used to run on the main run loop and started the mic inside its callback, so every
  key on the Mac waited for the mic. The tap now has its own thread and never waits for main: Esc and
  the send key are decided from `TapArming`, a snapshot main keeps current. A first try that asked
  main with a timeout still stalled typing (the default send key is Space) and ran slow work while
  the tap waited. New tap event types: use `deliver(_:)`, never call `handler` from the tap thread.
- AVAudioEngine pairs its input with the Mac's sound output in one aggregate device. With a
  Bluetooth headset in call mode (16 kHz) as the output, it got zero audio from a USB webcam mic or
  the MacBook mic, and first threw "Format mismatch" (the node reported the headset's format). A
  picked mic had probably never worked for anyone on a Bluetooth output. AVCaptureSession with
  16 kHz mono float `audioSettings` reads any mic; device UIDs are the same as Core Audio's.
- To test a mic on a real Mac without the app: `HotsauceDictate --meeting-audio-probe 3
  --dictation-mic --mic <UID>` (UIDs from `AVCaptureDevice.DiscoverySession` or This Mac's list).

## A downloadable offline speech model (Dec 2026, docs/PLAN-offline-speech-model.md)

- Check the weights' licence and the Swift package's optional parts, not just the package's
  licence: FluidAudio is Apache-2.0, but its default traits pull in a GPL-derived lexicon (TTS)
  and a prebuilt binary. Depending with `traits: []` drops them, and traits need swift-tools 6.2.
- Pin the package to a commit when the model files you need (the Neural Engine-safe exports) are
  newer than its last tag, and pin the model download to a Hugging Face revision with a SHA-256
  per file, so neither moves under you.
- The async `URLSession.download(for:delegate:)` doesn't report bytes as they arrive. For a
  progress bar use a download task with a `URLSessionDownloadDelegate` (`didWriteData`), and wrap
  it in `withTaskCancellationHandler` so Cancel really stops the transfer.
- Racing a model call against a timeout with a task group still waits for the loser: a cold model
  load blocked the timeout for minutes. Resume a continuation once from whichever finishes first.
- GitHub's macOS runners are virtual Macs with no Neural Engine: a Core ML model compiled for it
  can hang there on first load. Run the CI check on CPU/GPU (an env var the app reads), give every
  probe its own time limit, and print each step's output so a hang is visible.
- A page that polls the Mac while a download runs must stop polling when it stops asking (card
  closed, bridge gone), or the timer outlives the reason for it.
- `accent-color` doesn't colour a `<progress>` in Chrome; style `::-webkit-progress-value` and
  `::-moz-progress-bar` instead.
- To check a Mac-only web screen in a real browser, inject a fake
  `window.webkit.messageHandlers.<name>` with Playwright's `addInitScript` before the page loads,
  and press Escape to clear the demo's welcome dialog before clicking.

## iPhone dictation (Dec 2026)

- iOS custom keyboards can't use the microphone. Every dictation keyboard (Granola, Wispr Flow) pairs the keyboard with its host app, which records; the keyboard flips to the app the first time, then works in place. Plan any iPhone keyboard around that, and around TestFlight needing a paid Apple Developer account (free signing lasts 7 days and needs a Mac with Xcode).
- The no-App-Store route is Apple Shortcuts: Record Audio → Get Contents of URL (POST, body File) → Get Dictionary Value `text` → Copy to Clipboard. Shortcuts labels the file `audio/x-m4a` or sends no useful type, so the server maps m4a and sniffs the MP4 `ftyp` box.
- A key pasted into a shortcut lives in plain text and syncs through iCloud, so give it the narrowest allow list (the iPhone key can only transcribe), not the Mac's.
- Device kinds share one table; a new kind reusing the `hdt_` prefix needs `authenticateDevice` to be told which kinds it accepts, and anything kind-specific (like "On this Mac only") must key on the kind, not on "a device token was used".
- Signing a `.shortcut` file for one-tap install needs `shortcuts sign` on a Mac; the cloud can't do it.

## The iPhone keyboard app (Dec 2026)

- An iPhone keyboard can't record. The working pattern (Granola, Wispr Flow) is a host app that
  keeps an audio session running in the background, and a keyboard that talks to it through App
  Group defaults plus Darwin notifications. Keep the protocol in a plain Swift package
  (`apps/ios/HotsauceKit`) so it is tested with `swift test`; Linux runs it too
  (download.swift.org's Ubuntu tarball, about two minutes) when no Mac is at hand.
- Xcode 16 refuses an app extension built with `APPLICATION_EXTENSION_API_ONLY = NO`, so a
  keyboard can't call `UIApplication.open`. Walk the responder chain to the application and call
  `openURL:options:completionHandler:` through its method pointer instead.
- Darwin notifications carry no data and can be missed while a keyboard is coming up: put the data
  in the App Group and poll slowly as a backstop. Give each dictation an id so a reappearing
  keyboard never types a result twice, or into the wrong field.
- Two things start the listener on a cold launch (the URL handler and the screen's task); guard
  against both getting past the permission prompt. Headphones plugging in stop `AVAudioEngine`
  silently: observe `AVAudioEngineConfigurationChange`.
- Signing in CI with only an App Store Connect key: archive with `CODE_SIGN_IDENTITY="Apple
  Distribution"`, because automatic development signing wants a registered iPhone. TestFlight needs
  the app record in App Store Connect before the first upload.
- A sentence pasted twice *with different wording or capitals* is two write-ups, so two
  recordings, not a repeated ⌘V (that would be identical). On the Mac the cause was two copies of
  the app running (disk image or Downloads plus Applications), each with its own key tap. The app
  now keeps one copy (`OneCopyGuard`, run in `main.swift` before the tap starts) and each dictation
  claims its paste once (`PasteOnce`). Ask "were the two copies identical?" first when a duplicate
  paste is reported. docs/PLAN-dictate-paste-once.md.

- **The web Dictate button's lag is the mic opening, not the server** (Dec 14). In the Mac app's
  WKWebView, `getUserMedia` takes 1–2 s, and the button showed nothing until it resolved. Answer
  the press at once with an "opening" state, but keep the full glow, the "Stop" label and the start
  sound for when `MediaRecorder` is really running, or people talk into a mic that isn't open yet.
  Warming the mic on hover is only worth it in the Mac app (no prompt, slow open); in a browser it
  lights the mic dot and drops AirPods into call mode for a passing pointer.
- **Number each start when a press can be cancelled while something async opens.** A single
  "cancelled" flag lets press → cancel → press start two recordings and strand one mic. Give each
  start an id and let a mic that opens for an old id go.
- **React's development double mount** runs effect cleanups once: a `gone` ref set in a cleanup
  must be set back in the effect, or the dev server (not tests, not production) silently stops
  after the mic opens. The real-browser check against `VITE_MOCK_API=1 vite` caught it.
- **Live dictation over `/ws/dictation` (Dec 16, docs/PLAN-live-dictation.md):** Deepgram already
  emits interim and finalized segments on `/ws/dictation`, so gating `{ type: 'partial', text,
  interim }` behind `live: true` in `{ type: 'start' }` preserves backward compatibility with older
  Mac apps while letting new web and Mac clients render live words. On the Mac, Unicode
  `CGEvent.keyboardSetUnicodeString` (20 UTF-16 units per event, marked with `syntheticMarker`)
  types live phrases without disturbing the clipboard, and **Write it out** automatically falls back
  to **Floating preview** so raw bullet points aren't typed prematurely into the target app.

## A slow server, not a dead one (Dec 16 2026, docs/PLAN-dictate-stalled-server.md)

- **"Slow connection, still writing it up" for ~30 s was 25 s + a re-upload.** The Mac waited its
  full stream timeout, then sent the whole recording to the same slow server. Offline handling
  (A2) only covered a server that never said "ready"; a ready-then-stalled server needs its own
  path: write it up on the Mac.
- **Keep the server's worst case inside the client's wait.** Deepgram flush (10 s) + cleanup
  timeout (15 s) equalled the Mac's 25 s, so any one slow dependency used it all. Budget the
  server from the client's deadline backwards (`streamCleanupBudgetMs`).
- **Timings in the log answer this fast.** `fly logs -a <app> --no-tail | grep 'dictation {'`
  gives asrMs/llmMs per dictation; an asrMs far above the audio length on a stream means the
  process itself was slow (on Dec 16: shared-cpu-1x throttled by Search by meaning indexing),
  not Deepgram.

## AirPods delay: stereo call mode for new AirPods, the Mac's mic for the rest (Dec 18)
- Removing the warm mic (#383) brought back the Bluetooth call-mode switch on every press. The
  old warm mic kept AirPods in *mono* call mode (muffled music), which is why it was retired.
- Newer AirPods (Pro 2+, AirPods 4, Max 2) on macOS 15+ have a 48 kHz stereo call mode that
  Apple's driver exposes through undocumented properties (`shsp`, `shal`, `btfo`, `avcp`).
  Superwhisper 3.5–3.8 and the MIT app Airband use it: write `btfo`=1 *before* anything opens the
  mic (opening first lands in mono SCO and the driver then ignores `btfo`), wait for `avcp`='tsco',
  then hold the link with an IOProc whose stream usage is all zeros (no audio, no orange dot).
  Back to music: stop the IOProc, wait for the input to stop running (the driver ignores `btfo`=0
  while input IO runs), then `btfo`=0. Music playing when you switch gives 24 kHz instead of 48.
- Measured on a real Mac: the AirPods mic cost 0.4–0.5 s to first sound per press (once 1.4 s),
  the built-in mic 0.07 s. Users feel it as "seconds" because the first words are lost too.
- "It suddenly got fast" was another app (Claude's voice input) making macOS drop the AirPods as
  the default mic. Check `log show` for coreaudiod and the persisted timings before guessing.
- Older headsets: dictate with the Mac's own mic (or a USB webcam with the lid closed). Opening a
  different mic never switches the headset. Browsers can't do stereo call mode, so the web always
  does this.
- In a browser, transport isn't exposed. Chrome's labels carry "(Bluetooth)" and "(Built-in)";
  WebKit's (Safari, the Mac app) don't, so also match names (AirPods, Beats, Bose…). Labels are
  empty until mic permission is granted, so the first-ever press uses the default.

## A webcam whose mic sleeps (Dec 18 2026, docs/PLAN-webcam-mic-wake.md)

- Insta360 Link webcams sleep in privacy mode (lens down) a few seconds after no app uses them,
  and with Link Controller's "Mute in Privacy Mode" their mic sends digital silence. Opening only
  the mic doesn't wake them; turning the camera on does. The Mac app now opens the webcam's
  camera (frames dropped) when its mic stays silent, and remembers that mic for next time.
- A Core Audio input and its AVFoundation camera share no id. Match by name, with the kind words
  ("Microphone", "Camera") dropped, and never a "Virtual" camera.
- Don't wake too early: a webcam mic that is merely slow to start would be remembered and get its
  camera (and the green light) on every dictation. 1.2 s is past the usual slow start.
- An `AVCaptureVideoDataOutput` needs a delegate to be sure the camera streams; give it a no-op
  sink on its own queue rather than making the audio delegate take video frames (both protocols
  share the `captureOutput(_:didOutput:from:)` selector).

## Early cleanups on the Mac's direct path (Dec 2026)

- The Mac's direct-to-Deepgram path had its own early cleanups with none of the stream's limits:
  one `/clean` per Deepgram final, each a billed model call the server finishes even when the Mac
  cancels it, each a slot of the 30 a minute (a 429 at key-up pasted the raw words), and each
  counted in Year in review. Measured with `buildCleanupPrompt`: 20 finals were 20 calls and about
  21.8k tokens; 10 finals, 10 calls and 9.7k. `SpeculationPolicy` now mirrors socket.ts: at most 4
  early ones plus the final.
- New fields on a Mac request to `/clean` go in a header, never the JSON body: the body is a
  strict object, so an older self-hosted server would refuse the whole cleanup with a 400.
