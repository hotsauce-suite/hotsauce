# Mac app: call detection

Learnings from "Take notes on this Zoom call?" (`DictateCore/CallWatch.swift`, `HotsauceDictate/CallDetector.swift`).

- **A call app's hold on the mic flickers while the call starts.** Zoom joining muted, a device
  switch, or Core Audio changing between two reads can drop the app for one 2 s tick. The first
  version went back to idle on any missed tick, so a flickering start could never reach its 4 s
  and the offer silently never came. Keep the time the app was first seen and give up only after
  a gap of more than 4 s.
- **Read Core Audio once per tick.** The probe and the decision each read the process list, so
  they could disagree (the probe showed Zoom as a candidate on the same line that said no call).
  Pass one snapshot to both.
- **Make every "no" explainable from the terminal.** A missed offer had four possible reasons
  (already recording, the 10-minute cooldown, a flicker, notifications refused) and nothing on
  the Mac said which. `status.callLastDecision` in the app's defaults now does, and
  `--call-probe` prints it. The app's defaults domain is `dev.hotsauce.dictate`; the old
  `com.havenbiosec.hearth-dictate` domain is stale and misleads.
- **A tolerance test must fail on the old code.** A test with one dropped tick that only checks
  "one offer eventually" passes on the old code too (it restarts and offers 4 s later). Check the
  offer comes on time, and add a mic that flickers every other tick.
- **"The call: Silent" doesn't mean no permission.** A process tap delivers only what the Mac
  plays, and a quiet Zoom room plays nothing, so a 3 s check failed on a working setup. Exact
  zeros can't tell "not allowed" from "nobody talking" either. The check now keeps listening in
  Mac mode and the message names the permission with a button to it.
- **TCC keys a self-signed app by its designated requirement** (`identifier … and certificate
  root = H"…"`), so rebuilds signed by the same local certificate keep their grants; a new bundle
  id (the rename) is a new app that has to be allowed again.
- **In zsh, `log` is a builtin.** `log show …` silently prints nothing; use `/usr/bin/log`.
- **Call-end auto-stop only knew the app's own recordings.** A meeting started from the call notice
  in mic-only mode never stopped. The page now tells the app it follows the call (`follow-call`).
- **Calendar reminder and call notice share one delegate.** `Reminders` is the
  `UNUserNotificationCenter` delegate for every notice, and `setNotificationCategories` replaces
  the whole set, so register all categories in one place. A notice with no category still opens its
  `path` on click; only a reminder's `join` key opens a call link, and only an http(s) one.
- **A test that starts a Mac-mode meeting must stop it before removing the fake bridge.** Deleting
  `window.hearthMac` in `finally` first left the live meeting running, which slowed unrelated test
  files in the same full run (the meeting note Enhance test failed 3 of 3 on CI, never alone).
  Bisect a "flake" that only shows up in the full suite by dropping the new tests and rerunning.
- **Auto-start must wait for the event's title.** The title state is set from the event in an
  effect, so an auto-start effect in the same commit still sees "Zoom call". Wait until the title
  matches the event (unless the member typed one), and key the form on the query so a second
  reminder opened on the same page starts fresh.
- **The Mac app's window can't share a tab's sound.** WKWebView grants `getDisplayMedia` with a
  video track and no audio, so "Meet tab + mic" inside the app silently became mic only (Nov 23,
  a Google Meet recorded only one side). Inside the app, the process tap is the only way to hear a
  call; the Start page hides the tab choice there.
- **Diagnose from the Mac's unified log first.** `/usr/bin/log show` for the app's process showed
  the four window shares without audio and that no tap device was ever created, which settled
  which path recorded in minutes, before touching any code.
- **Browsers are calls too, named from window titles.** Chrome's mic runs in
  `com.google.Chrome.helper`; the window titles (read with Accessibility, which Dictate already
  has) say "Meet - abc-defg-hij". Safari can't be told apart from the app's own window: both use
  WebKit's GPU process.
- **Wait only when unsure.** The 4 s wait guards against brief mic grabs, but a Zoom or a Meet tab
  holding the mic is already certain, and the wait read as "slow" next to Granola. Offer on the
  first tick for those, keep the wait for browsers on other sites, and read window titles fresh
  until a call starts (the 30 s cache would otherwise hide a Meet tab opened seconds ago).
- **"Sure" needs care.** Messaging apps (WhatsApp, Slack) hold the mic for voice notes, so only
  meeting-only apps skip the wait, and a browser's titles must stay fresh through the whole
  starting phase, not just its first tick, or the 30 s cache hides the Meet title that arrives a
  second later. Known gap: any window showing Meet makes the browser sure, even if the mic is on
  another tab.
- **A hidden app hides its floating cards too.** ⌘Q (the soft quit) and Paste call `NSApp.hide`,
  and a hidden app's windows stay hidden even after `orderFrontRegardless`. The reminder card
  (Dec 18) was "shown" a minute early with nothing on screen, because Morgan had pressed ⌘Q
  earlier. Every overlay that must appear while the app is in the background needs
  `canHide = false`. `status.remindersLastPosted` now records `visible=` and `appHidden=` so the
  next "no reminder" can be read straight from `defaults read dev.hotsauce.dictate`.
- **Only the last decision was kept, so a miss couldn't be traced.** On Dec 23 a Google Meet
  recording ran on after the goodbyes. `status.callLastDecision` said only "call ended" (nothing
  to stop) 24 s after the goodbyes, and the app wrote nothing to the system log, so whether the
  member had already stopped it by hand or the recording never matched the call couldn't be told.
  Every decision now also goes to the unified log (subsystem `dev.hotsauce.dictate`, category
  `calls`) and to `status.callDecisions` (the last 30), and a call that ends with nothing to stop
  says whether anything was recording. Read those first on the next "it didn't stop".
- **A quick end needs an undo.** 20 s of waiting plus a 30 s countdown is almost a minute of
  recording after "bye" with no sign the app saw the call end. Sure calls now end after 8 s (and
  at least 4 reads, so skipped ticks can't fake it), but a Bluetooth switch or a breakout room can
  leave the mic that long mid-call, so the end is undone (`call-resumed`) if the call takes the mic
  back within 35 s. Whether Meet and Zoom keep the mic while muted is unverified; the undo is what
  makes the shorter wait safe either way.
- **One card, two meetings: the last one wins.** Reminders for meetings starting at the same minute
  were shown one after another on the single floating card, so only the last could be clicked, and
  "nearest start" broke the tie by dictionary order. Anything shown on a shared card has to take the
  whole batch, and a tie has to be asked about, not broken (docs/PLAN-right-meeting.md).
