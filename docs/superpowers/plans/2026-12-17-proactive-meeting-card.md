# Proactive Meeting Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Hotsauce's top-right floating dark recording card proactively ~1 minute before upcoming calendar meetings, with **Join & take notes** (opens the Meet/Zoom link and starts recording) and a subtle **Notes only** action.

**Architecture:** Lift `CallOffer` out of `CallDetector` into `AppDelegate` so `Reminders` and `CallDetector` share a single tagged floating panel (`NSPanel` at `.statusBar` level). Add pure presentation and acceptance-grace helpers to `DictateCore` (`MeetingReminders.swift`), switch `Reminders` from posting `UNUserNotificationCenter` banners to presenting on `CallOffer` (keeping `Reminders` as `UNUserNotificationCenterDelegate` for updates, server notices, and call-end alerts), and update Settings and Help copy to match.

**Tech Stack:** Swift 6.2 (`DictateCore`, `HotsauceDictate`, SwiftUI, AppKit, Swift Testing), React/TypeScript (`apps/web`), Vitest (`site/help.test.js`, `apps/web`).

**Spec:** `docs/superpowers/specs/2026-12-17-proactive-meeting-card-design.md`

## Global Constraints

- macOS 14+ target (`apps/dictate-mac/Package.swift`); `CallOffer` must remain a non-activating `.statusBar` floating `NSPanel` with first-click pass-through and never steal focus.
- Only `http`/`https` URLs with a non-empty host (`UpcomingMeeting.joinURL`) may ever be opened from a calendar invite.
- Nothing starts recording without a click on the card.
- Never show two overlapping meeting offers (no Notification Center meeting banner alongside the card, and no second card when the call starts).
- Keep `Reminders` as `UNUserNotificationCenterDelegate` for app updates, server notices (`ServerNoticesPoller`), and "The call ended" alerts, and keep `ServerNoticesPoller`'s `ownMeetings` flag wired to `settings.meetingReminders`.
- No new Settings toggle; reuse the existing **Meeting reminders** switch.
- Button labels when `joinURL != nil`: primary **Join & take notes**, subtle secondary **Notes only**. Without a call link: single **Take notes** button.
- Proactive reminder card stays visible for **180 seconds** (active-call card stays **90 seconds**); visual-only (silent).

## Review Focus

1. **Duplicate card right after clicking "Join & take notes":** User clicks **Join & take notes**, browser opens Google Meet 0.5 s later and takes the mic before `StartMeeting.tsx` finishes its sound check (`suite.recordingMeetingSession` is briefly `nil`). `CallDetector` must NOT immediately re-pop a "Take notes" card for the meeting the user just accepted. *(Pinned by Task 1 `acceptedMeetingSuppressesImmediateCallOffer` and Task 2 `CallDetector` check.)*
2. **Host-matching spoofing on call provider names:** A malicious or weird host like `evil-zoom.us` or `meet.google.com.evil.example` must NOT be labeled `"Zoom"` or `"Google Meet"`; only exact host or dot-prefixed subdomains match, and non-`http(s)` links return `nil`. *(Pinned by Task 1 `callServiceNameMatchesKnownHostsStrictly`.)*
3. **Blank or whitespace-only calendar event titles:** An invite titled `"   "` must fall back to `"Upcoming meeting"` instead of rendering an empty heading row on the card. *(Pinned by Task 1 `displayTitleFallsBackWhenBlank`.)*
4. **Unrelated call ending while a proactive reminder is on screen:** If `CallDetector` fires `.callOver` or `offerCallNotes` is turned off while a proactive reminder card for the next meeting is visible, `CallDetector` must only hide cards with tag `"call"`, never the proactive reminder card (and `Reminders.withdraw(meeting)` must only hide that specific meeting's tag). *(Pinned by Task 1 `offerTagMatching` / Task 2 tagged `CallOffer.hide(ifTag:)`.)*
5. **Help search index drift:** Editing `site/public/help/meetings.html` or `chrome-extension.html` without re-running `node scripts/update-help-keywords.mjs` breaks `site/help.test.js`. *(Pinned by Task 3 verification step running `pnpm test` including `site/help.test.js`.)*

---

### Task 1: Add reminder card presentation & acceptance-grace logic to `DictateCore`

**Files:**
- Modify: `apps/dictate-mac/Sources/DictateCore/MeetingReminders.swift`
- Test: `apps/dictate-mac/Tests/DictateCoreTests/SuiteRouterTests.swift`

**Interfaces:**
- Produces on `UpcomingMeeting`:
  - `public var displayTitle: String`
  - `public var callServiceName: String?`
  - `public var reminderSubtitle: String`
- Produces on `ReminderPlanner`:
  - `public static let acceptGrace: TimeInterval = 90`
  - `public mutating func markAccepted(_ meeting: UpcomingMeeting, at now: Date)`
  - `public func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool`
- Produces helper enum `OfferTag`:
  - `public static func shouldHide(current: String?, requested: String?) -> Bool`

- [ ] **Step 1: Write the failing tests in `apps/dictate-mac/Tests/DictateCoreTests/SuiteRouterTests.swift`**

Add these `@Test` cases to `MeetingReminderTests`:

```swift
    @Test func displayTitleFallsBackWhenBlank() {
        #expect(UpcomingMeeting(id: "1", title: "  Standup  ", start: now, attendees: []).displayTitle == "Standup")
        #expect(UpcomingMeeting(id: "2", title: "   \n ", start: now, attendees: []).displayTitle == "Upcoming meeting")
    }

    @Test func callServiceNameMatchesKnownHostsStrictly() {
        func service(_ link: String?) -> String? {
            UpcomingMeeting(id: "1", title: "T", start: now, attendees: [], meetLink: link).callServiceName
        }
        #expect(service("https://meet.google.com/abc-defg-hij") == "Google Meet")
        #expect(service("https://us05web.zoom.us/j/123456") == "Zoom")
        #expect(service("https://zoom.us/j/123456") == "Zoom")
        #expect(service("https://teams.microsoft.com/l/meetup-join/1") == "Microsoft Teams")
        #expect(service("https://teams.live.com/meet/123") == "Microsoft Teams")
        #expect(service("https://acme.webex.com/meet/alex") == "Webex")
        #expect(service("https://whereby.com/room") == "Whereby")
        #expect(service("https://evil-zoom.us/j/1") == nil)
        #expect(service("https://meet.google.com.evil.example/abc") == nil)
        #expect(service("zoommtg://zoom.us/join?confno=1") == nil)
        #expect(service(nil) == nil)
    }

    @Test func reminderSubtitleIncludesKnownService() {
        let meet = UpcomingMeeting(id: "1", title: "T", start: now, attendees: [], meetLink: "https://meet.google.com/abc")
        let custom = UpcomingMeeting(id: "2", title: "T", start: now, attendees: [], meetLink: "https://call.example.com/1")
        let none = UpcomingMeeting(id: "3", title: "T", start: now, attendees: [.init(email: "a@b.com")])
        #expect(meet.reminderSubtitle == "Starts in 1 min · Google Meet")
        #expect(custom.reminderSubtitle == "Starts in 1 min")
        #expect(none.reminderSubtitle == "Starts in 1 min")
    }

    @Test func acceptedMeetingSuppressesImmediateCallOffer() {
        var planner = ReminderPlanner()
        let standup = meeting("standup", in: 60)
        _ = planner.due([standup], now: now)
        #expect(!planner.wasRecentlyAccepted(standup, at: now))
        planner.markAccepted(standup, at: now)
        #expect(planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(30)))
        #expect(planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(89)))
        #expect(!planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(91)))
        // A different meeting is unaffected.
        #expect(!planner.wasRecentlyAccepted(meeting("other", in: 60), at: now.addingTimeInterval(10)))
    }

    @Test func offerTagMatchingOnlyHidesMatchingOrUnconditional() {
        #expect(OfferTag.shouldHide(current: "meeting abc", requested: "meeting abc"))
        #expect(!OfferTag.shouldHide(current: "meeting abc", requested: "call"))
        #expect(!OfferTag.shouldHide(current: "call", requested: "meeting abc"))
        #expect(OfferTag.shouldHide(current: "meeting abc", requested: nil))
        #expect(!OfferTag.shouldHide(current: nil, requested: "call"))
    }
```

- [ ] **Step 2: Run `swift test` to verify the new tests fail**

Run: `swift test --package-path apps/dictate-mac --filter MeetingReminderTests`
Expected: FAIL to compile because `displayTitle`, `callServiceName`, `reminderSubtitle`, `markAccepted`, `wasRecentlyAccepted`, and `OfferTag` are not defined.

- [ ] **Step 3: Implement the helpers in `apps/dictate-mac/Sources/DictateCore/MeetingReminders.swift`**

- Add `public var displayTitle: String` on `UpcomingMeeting`: trimmed `title`, returning `"Upcoming meeting"` if empty.
- Add `public var callServiceName: String?` on `UpcomingMeeting`: reads `joinURL?.host?.lowercased()` and matches exact host or `.\(domain)` suffix (`meet.google.com` → `"Google Meet"`, `zoom.us`/`zoom.com` → `"Zoom"`, `teams.microsoft.com`/`teams.live.com` → `"Microsoft Teams"`, `webex.com` → `"Webex"`, `whereby.com` → `"Whereby"`, `slack.com` → `"Slack"`, `discord.gg`/`discord.com` → `"Discord"`).
- Add `public var reminderSubtitle: String` on `UpcomingMeeting`: `"Starts in 1 min · \(service)"` when `callServiceName` is present, else `"Starts in 1 min"`.
- In `ReminderPlanner`: add `public static let acceptGrace: TimeInterval = 90`, `private var accepted: [String: Date] = [:]`, `public mutating func markAccepted(_ meeting: UpcomingMeeting, at now: Date)` (keyed by `Self.key(meeting)`, pruning entries older than `acceptGrace`), and `public func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool` (`now >= at && now.timeIntervalSince(at) < Self.acceptGrace`).
- Add `public enum OfferTag`: `public static func shouldHide(current: String?, requested: String?) -> Bool` returning `false` when `current == nil`, `true` when `requested == nil`, otherwise `current == requested`.

- [ ] **Step 4: Run `swift test` to verify all tests pass**

Run: `swift test --package-path apps/dictate-mac --filter MeetingReminderTests`
Expected: PASS (all existing and new `MeetingReminderTests` succeed).

- [ ] **Step 5: Commit**

```bash
git add apps/dictate-mac/Sources/DictateCore/MeetingReminders.swift apps/dictate-mac/Tests/DictateCoreTests/SuiteRouterTests.swift
git commit -m "feat(mac): add proactive meeting card presentation and grace helpers"
```

---

### Task 2: Share `CallOffer` across `Reminders` and `CallDetector`

**Files:**
- Modify: `apps/dictate-mac/Sources/HotsauceDictate/CallOffer.swift`
- Modify: `apps/dictate-mac/Sources/HotsauceDictate/Reminders.swift`
- Modify: `apps/dictate-mac/Sources/HotsauceDictate/CallDetector.swift`
- Modify: `apps/dictate-mac/Sources/HotsauceDictate/AppDelegate.swift`

**Interfaces:**
- Consumes from Task 1: `UpcomingMeeting.displayTitle`, `UpcomingMeeting.reminderSubtitle`, `ReminderPlanner.markAccepted(_:at:)`, `ReminderPlanner.wasRecentlyAccepted(_:at:)`, `OfferTag.shouldHide(current:requested:)`.
- Produces on `CallOffer`:
  - `static let showFor: TimeInterval = 90`
  - `static let reminderShowFor: TimeInterval = 180`
  - `func show(title: String, subtitle: String, detail: String? = nil, primaryLabel: String = "Take notes", secondaryLabel: String? = nil, showFor duration: TimeInterval = CallOffer.showFor, tag: String? = nil, primaryAction: @escaping () -> Void, secondaryAction: (() -> Void)? = nil)`
  - `func hide(ifTag tag: String? = nil)`
- Produces on `Reminders`:
  - `init(suite: SuiteWindow, offer: CallOffer, isEnabled: @escaping () -> Bool)`
  - `func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool`
- Produces on `CallDetector`:
  - `init(suite: SuiteWindow, reminders: Reminders, offer: CallOffer, isEnabled: @escaping () -> Bool)`

- [ ] **Step 1: Update `CallOffer.swift` to support primary + subtle secondary actions, configurable duration, and tags**

- Add `static let reminderShowFor: TimeInterval = 180`.
- Extend `CallOffer.Model` with `@Published var primaryLabel = "Take notes"` and `@Published var secondaryLabel: String?` (rename or keep `app` as `subtitle` in `Model`).
- Store `private var currentTag: String?` and `private var secondaryAction: (() -> Void)?`.
- In `show(...)`: cancel `hideWork`, update `model` (`title`, `subtitle`, `detail`, `primaryLabel`, `secondaryLabel`), set `currentTag = tag`, `takeNotes = primaryAction`, `self.secondaryAction = secondaryAction`.
  - Size the card cleanly: width `384` (panel `400`) when `secondaryLabel != nil` else `340` (panel `356`); height `detail == nil ? (secondaryLabel == nil ? 64 : 78) : (secondaryLabel == nil ? 100 : 104)` (panel adds `16` for the `8` pt padding around the close button).
  - Schedule `hideWork` after `duration`.
- In `hide(ifTag tag: String? = nil)`: check `guard OfferTag.shouldHide(current: currentTag, requested: tag) else { return }`, then cancel `hideWork`, clear `currentTag`, `takeNotes`, `secondaryAction`, and call `panel.orderOut(nil)`.
- In `CallOfferView`: stack the primary button (`Text(model.primaryLabel).fixedSize()`, `accessibilityIdentifier("call-offer-take-notes")`) and, when `let secondary = model.secondaryLabel`, a subtle text button underneath (`Text(secondary).font(.system(size: 11.5, weight: .medium)).foregroundStyle(.white.opacity(0.68))`, `accessibilityIdentifier("call-offer-secondary")`) inside a `VStack(alignment: .trailing, spacing: 5)`. Keep both inside `FirstClickHostingView`.

- [ ] **Step 2: Update `Reminders.swift` to present proactive reminders on `CallOffer`**

- Inject `private let offer: CallOffer` in `init(suite: SuiteWindow, offer: CallOffer, isEnabled: @escaping () -> Bool)` and track `private var shownTag: String?`.
- In `start()`: keep `UNUserNotificationCenter.current().delegate = self` and the `updateCategory` registration (remove unused `withLink`/`withoutLink`/`joinAction`/`notesAction` meeting notification categories since meeting reminders no longer post to Notification Center).
- In `check()`: when `!isEnabled()`, hide any shown reminder via `if let tag = shownTag { offer.hide(ifTag: tag); shownTag = nil }`.
- In `notify(_ meeting: UpcomingMeeting, prep: String?)`:
  - Compute `let tag = Self.identifier(meeting)` and set `shownTag = tag`.
  - Set `UserDefaults.standard.set("shown \(meeting.id) at \(ISO8601DateFormatter().string(from: Date()))", forKey: "status.remindersLastPosted")`.
  - If `let join = meeting.joinURL`:
    - Call `offer.show(title: meeting.displayTitle, subtitle: meeting.reminderSubtitle, detail: prep, primaryLabel: "Join & take notes", secondaryLabel: "Notes only", showFor: CallOffer.reminderShowFor, tag: tag, primaryAction: { ... }, secondaryAction: { ... })`.
    - `primaryAction` marks `self.planner.markAccepted(meeting, at: Date())`, clears `shownTag`, and calls `self.openNotes(path: meeting.startPath, join: join)`.
    - `secondaryAction` marks `self.planner.markAccepted(meeting, at: Date())`, clears `shownTag`, and calls `self.openNotes(path: meeting.startPath, join: nil)`.
  - Else:
    - Call `offer.show(title: meeting.displayTitle, subtitle: meeting.reminderSubtitle, detail: prep, primaryLabel: "Take notes", secondaryLabel: nil, showFor: CallOffer.reminderShowFor, tag: tag, primaryAction: { ... })`.
    - `primaryAction` marks `self.planner.markAccepted(meeting, at: Date())`, clears `shownTag`, and calls `self.openNotes(path: meeting.startPath, join: nil)`.
- Add `private func openNotes(path: String, join: URL?)`: calls `suite.show()`, `suite.open(path: path)`, and when `let join`, schedules `NSWorkspace.shared.open(join)` after `0.5` s.
- Add `func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool { planner.wasRecentlyAccepted(meeting, at: now) }`.
- In `withdraw(_ meeting: UpcomingMeeting)`: call `offer.hide(ifTag: Self.identifier(meeting))` and clear `shownTag` if it matches.

- [ ] **Step 3: Update `CallDetector.swift` and `AppDelegate.swift` to share `CallOffer`**

- In `CallDetector.swift`:
  - Replace `private let offer = CallOffer()` with injected `private let offer: CallOffer` in `init(suite: SuiteWindow, reminders: Reminders, offer: CallOffer, isEnabled: @escaping () -> Bool)`.
  - Add `private static let offerTag = "call"`.
  - In `check()` and `apply(_:)`, replace `offer.hide()` with `withdrawOffer()` which calls `offer.hide(ifTag: Self.offerTag)`.
  - In `case .offerNotes(let name)`: when `let meeting = reminders.remindedMeeting(at: Date())`:
    - If `reminders.wasRecentlyAccepted(meeting, at: Date())`, call `reminders.withdraw(meeting)`, `record(name, "not offered: reminder already accepted for “\(meeting.title)”")`, and return without showing a duplicate card.
    - Otherwise withdraw `meeting` and call `offerNotes(title: meeting.displayTitle, app: name, detail: reminders.prepLine(for: meeting), path: meeting.callStartPath(app: name))`.
  - In `offerNotes(...)`: call `offer.show(title: title, subtitle: app, detail: detail, tag: Self.offerTag) { ... }`.
- In `AppDelegate.swift`:
  - Add `private let callOffer = CallOffer()`.
  - Pass `offer: callOffer` to `Reminders(suite: suite, offer: callOffer)` and `CallDetector(suite: suite, reminders: reminders, offer: callOffer)`.

- [ ] **Step 4: Build and run the full Swift test suite**

Run: `swift build --package-path apps/dictate-mac && swift test --package-path apps/dictate-mac`
Expected: Build succeeds with zero errors and all `DictateCoreTests` pass.

- [ ] **Step 5: Commit**

```bash
git add apps/dictate-mac/Sources/HotsauceDictate/CallOffer.swift apps/dictate-mac/Sources/HotsauceDictate/Reminders.swift apps/dictate-mac/Sources/HotsauceDictate/CallDetector.swift apps/dictate-mac/Sources/HotsauceDictate/AppDelegate.swift
git commit -m "feat(mac): show proactive meeting reminder on floating CallOffer card"
```

---

### Task 3: Keep Settings UI and Help docs current

**Files:**
- Modify: `apps/web/src/routes/settings/MeetingsSettingsPage.tsx:104-112`
- Modify: `site/public/help/meetings.html:46-55`
- Modify: `site/public/help/chrome-extension.html:59-61`
- Modify: `site/public/help/mac-app.html:47-49`
- Regenerate: `site/public/help/index.html` (via `node scripts/update-help-keywords.mjs`)

**Interfaces:**
- Keeps `mac-meetingReminders` testId and `notificationsWanted` behavior unchanged so `apps/web/src/routes/settings/ToolsPages.test.tsx` continues to pass.

- [ ] **Step 1: Update the Meeting reminders description in `MeetingsSettingsPage.tsx`**

Change the `meetingReminders` row hint in `apps/web/src/routes/settings/MeetingsSettingsPage.tsx` from:
`"A notification a minute before each meeting with other people."`
to:
`"A card at the top of the screen a minute before each meeting, with one click to join and take notes."`

- [ ] **Step 2: Update the Help Center articles and regenerate search keywords**

- In `site/public/help/meetings.html`:
  - Update the proactive calendar reminder paragraph (line 47) to describe the top-right floating card appearing about a minute before a calendar meeting with **Join & take notes** (opening the call link and starting notes in one click) and **Notes only**, or **Take notes** when there is no link, and replacing cleanly when the call starts.
  - Update the meeting prep paragraph (line 54) to reflect that the Mac app's reminder card shows the prep line at top-right (while web/phone push reminders can show on a locked screen).
- In `site/public/help/chrome-extension.html` (line 60) and `site/public/help/mac-app.html` (line 48): align the short Mac-app reminder description with the proactive card (**Join & take notes** / **Notes only**).
- Run `node scripts/update-help-keywords.mjs` to update `site/public/help/index.html`.

- [ ] **Step 3: Run verification gates**

Run:
- `pnpm test site/help.test.js apps/web/src/routes/settings/ToolsPages.test.tsx`
- `pnpm lint`
- `pnpm typecheck`
- `swift test --package-path apps/dictate-mac && swift build --package-path apps/dictate-mac`

Expected: All tests, lint, typecheck, and Swift build pass with zero errors.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/routes/settings/MeetingsSettingsPage.tsx site/public/help/meetings.html site/public/help/chrome-extension.html site/public/help/mac-app.html site/public/help/index.html
git commit -m "docs: describe proactive Mac meeting card in settings and help"
```
