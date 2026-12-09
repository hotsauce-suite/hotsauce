# Plan: the Mac app shows Hotsauce's notifications

## Status

Built 2026-12-09. Morgan clicked Chrome's "Your Briefcast is ready" notification on his Mac and
Hotsauce didn't open (again, after PLAN-notification-clicks.md). Chrome had no Hotsauce tab, so
the click could only open a new Chrome tab, and Morgan works in the Mac app. Rather than keep
chasing Chrome, the Mac app now shows the server's notifications itself while it runs.

## Requirements

1. The server keeps each notification it sends (meeting and task reminders, check-ins, mentions,
   Briefcast) for the member's Mac app, once per notification however many browsers get it.
2. `GET /api/desktop/notifications?after=<cursor>` (signed-in session only) returns the member's
   notifications after the cursor and a new cursor. Without a cursor it returns none, only where
   to start, so a new app doesn't replay the day. Each call marks the member's Mac app running
   for 90 seconds.
3. While a member's Mac app is running, their browsers that could be on that Mac (subscribed from
   a Mac, or, for subscriptions from before platforms were kept, Chrome's push service when the
   member has no subscription known to be on a Mac) don't get the notification. Phones and other
   computers still do. Meeting reminders too: the app shows its own (with Join) when its meeting
   reminders are on and says so with `own=meetings`, so the suite keeps none for it; otherwise
   it shows the suite's. A meeting reminder the app missed by more than 5 minutes is dropped.
4. A notification a browser on the Mac already took (the app wasn't running) isn't shown again
   by the app when it comes back; one the browser failed to take is.
5. Settings' "Send test notification" always goes to the browsers, never the app.
6. Subscribing records the browser's platform from its User-Agent.
7. The Mac app checks every 30 seconds through its signed-in page, only while macOS allows its
   notifications (otherwise the browser keeps them), and shows each one as a macOS notification.
   A click opens the notification's page in the app's window; a page off the suite opens Today.
8. Each workspace keeps its own cursor in the app.

## Tests

- R1, R3–R6: `apps/server/src/meetings/reminders/mac.test.ts`.
- R2, R5, R6 end to end: `apps/server/test/integration/meetings.test.ts` ("hands the Mac app…").
- R7 (reply, page), R8: `apps/dictate-mac/Tests/DictateCoreTests/ServerNoticesTests.swift`.
- R7 in the real app: a person with the Mac app running sends a mention or waits for Briefcast.

## Not done

- The Chrome click itself (no Hotsauce tab open) is still Chrome's `openWindow`; the click logs
  what it did at chrome://serviceworker-internals.
