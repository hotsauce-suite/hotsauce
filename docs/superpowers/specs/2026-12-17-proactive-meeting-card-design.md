# Proactive Meeting Card (Mac App)

## Intent & Why
About a minute before a calendar meeting Hotsauce knows about, the Mac app currently posts a macOS Notification Center banner (`Reminders.swift`), while retroactive call detection shows a prominent top-right floating dark card (`CallOffer.swift`). macOS Notification Center banners vanish quickly or are silenced by Focus / Do Not Disturb, so proactive reminders go unseen until the user joins the call manually and gets the retroactive card. Showing the proactive 1-minute reminder on the floating card itself makes upcoming meetings unmistakable and lets one click both open the Meet/Zoom link and start recording.

## Goals, Non-Goals, Anti-Goals
- **Goals:**
  - Show the floating top-right `CallOffer` card proactively ~1 minute before upcoming calendar meetings (using the existing `ReminderPlanner` 90 s lead and attendees-or-call-link rule).
  - When the meeting has a valid `http(s)` call link (`joinURL`), show **Join & take notes** as the primary button (starts recording via `via=mac-reminder` and opens the link in the browser/call app 0.5 s later so the call lands in front) and a subtle **Notes only** secondary action (starts recording without opening the link).
  - When there is no call link, show the single **Take notes** primary button.
  - Show the meeting title, timing/provider subtitle (e.g. `Starts in 1 min · Google Meet`, `Starts in 1 min · Zoom`, or `Starts in 1 min`), and the optional 1-line meeting prep when available.
  - Keep a single card on screen at all times: if the user ignores the proactive card and joins the call themselves, `CallDetector` replaces/updates that same card in place with the active-call offer (`Take notes`, `via=mac-call` so recording auto-stops when the call ends); if recording is already running, hide it.
  - Update user-facing descriptions in Mac Settings (`MeetingsSettingsPage.tsx`) and help docs (`site/public/help/meetings.html` / `site/public/help/index.html`) to match.
- **Non-Goals:**
  - Changing calendar polling cadence, `ReminderPlanner` eligibility rules, or server-side web push reminders.
  - Adding a new toggle in Settings (reuses the existing **Meeting reminders** switch).
  - Changing how `UNUserNotificationCenter` handles app updates, server notices (`ServerNoticesPoller`), or "The call ended" alerts.
- **Anti-Goals:**
  - Never show two overlapping notifications (no simultaneous Notification Center banner + floating card, and no second card when the call starts).
  - Never steal keyboard focus when the proactive card appears.
  - Never start recording automatically without a click.
  - Never open non-`http(s)` URLs from calendar invites.

## Constraints
- macOS 14+ (`Package.swift` target); `CallOffer` uses AppKit/SwiftUI (`NSPanel` at `.statusBar` level with `nonactivatingPanel` + first-click pass-through) and works with or without macOS Notification Center permission.
- `Reminders` must remain `UNUserNotificationCenterDelegate` because `ServerNoticesPoller`, `AppDelegate` update-ready alerts, and `CallDetector`'s "The call ended" notification still route through it.
- `ServerNoticesPoller` still passes `ownMeetings` (`settings.meetingReminders`) so the server suppresses duplicate web push meeting reminders while the Mac app is running.

## Approaches Considered
1. **Approach A — Shared `CallOffer` floating card replaces the Notification Center meeting banner *(Picked)*:**
   Lift `CallOffer` out of `CallDetector` into `AppDelegate` and share one instance across `Reminders` and `CallDetector`. `Reminders` presents due meetings on `CallOffer` (with primary **Join & take notes** + subtle **Notes only** when `joinURL != nil`) instead of posting a `UNUserNotificationCenter` banner; `CallDetector` updates or hides that same card when a call starts.
   - *Tradeoffs:* Always visible regardless of Focus/DND or Notification Center banner style, single surface, minimal state. Does not leave an entry in macOS Notification Center history if the user was away from their desk.
   - *Why picked:* Directly solves why proactive reminders were missed while keeping one consistent, uncluttered UI.
2. **Approach B — Shared `CallOffer` card + Notification Center fallback when locked/idle:**
   Same floating card when active, plus posting to `UNUserNotificationCenter` if the screen is locked or idle.
   - *Tradeoffs:* Leaves a Notification Center record when away, at the cost of screen-lock/idle detection and coordinating two reminder channels. Rejected to keep behavior simple and predictable.

## Decisions Made by Owner
- Approach A (shared floating card replacing the Notification Center meeting banner).
- When a meeting has a call link: primary button is **Join & take notes** (starts recording and opens the call link), paired with a subtle secondary **Notes only** action.

## Calls Left to Builder (Check These)
- **Auto-hide duration:** Keep the proactive reminder card visible for **180 seconds** (3 minutes, covering ~1 min before start through ~2 min after start) vs. 90 seconds for active-call cards, unless clicked, dismissed, or replaced by `CallDetector`.
- **Subtitle provider label:** Infer friendly provider names (`Google Meet`, `Zoom`, `Microsoft Teams`, `Webex`, etc.) from `joinURL.host` in `DictateCore` (`UpcomingMeeting`) for the subtitle (`Starts in 1 min · Google Meet`), falling back to `Starts in 1 min`.
- **Subtle sound:** Play no jarring system alert (or keep silent like `CallOffer` today? Builder call: keep visual-only like `CallOffer` today, matching Granola's calm top-right card, unless requested otherwise).
- **Already recording guard:** If `suite.recordingMeetingSession != nil` when a proactive reminder comes due, still show the reminder only if it's a different meeting — actually, skip showing nothing? Better: check whether the user is already recording; if they're already recording another meeting, showing the upcoming reminder lets them switch, so only `CallDetector` hides the card once a call starts while recording. (We can also hide any active proactive card immediately when `suite.open(path:)` starts recording from a click.)
- **Dismissal tracking:** Clicking `×` hides the card and records the dismissal for `status.remindersLastPosted` (e.g. `shown <id> at ...`). If the user later joins the call in Meet/Zoom, `CallDetector` still offers **Take notes** for that meeting unless they are already recording.
