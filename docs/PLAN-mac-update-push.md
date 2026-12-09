# Plan: Mac app updates arrive within minutes

## Status
- 2026-12-09: built in one PR with the 15-minute check. Morgan asked "how can we make macos app
  updates more realtime?" and picked instant push.

## Why
The server learned of a new Mac build within ten minutes, but the app asked every six hours, so
a build Morgan had just shipped wasn't offered for hours.

## Requirements
1. The server looks for the newest Mac build every three minutes (a conditional GitHub lookup,
   so an unchanged answer doesn't count against the 60 an hour allowed without a token). When the
   build changes it fetches the new app and zip first, and only once both are the new build here
   (a failed fetch waits for the next look), sends `{ type: 'mac-app', version, build }` to every signed-in WebSocket client. The
   build it starts with is never announced.
2. The web app, on that event inside the Mac app, asks the app's update bridge to `check`.
3. The Mac app's update bridge takes `check` and looks for its update, at most once every 30 s; a
   push inside that window checks when it ends, not never.
4. Without a push (an older server, a closed window, a dropped socket), the app still checks every
   15 minutes, after waking, and when switched to (at most every 5 minutes).
5. A download that failed for a reason that may pass isn't tried again for 10 minutes, doubling to
   2 hours, so frequent checks on a bad connection don't fetch the app over and over.

## Tests
- R1: `macApp.test.ts` (watch: quiet on start, one call per new build, app fetched first);
  `sync.test.ts` (announce reaches every signed-in client, none unsigned).
- R2: `macUpdatePush.test.ts`.
- R1 also: the app isn't announced until it has really arrived (`macApp.test.ts`).
- R3, R4, R5: `AppUpdateTests` (`check` parses), `UpdateCheckTests` (intervals, retry waits).
