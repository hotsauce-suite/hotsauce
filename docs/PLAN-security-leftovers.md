# Leftovers from the December security review

Follow-up to `docs/PLAN-crypto-review.md`: the low-severity items that review left open. The
owner accepted them as one small piece of work on 2026-12-16, and also accepted leaving three
things as they are (below).

## Status

- 2026-12-16: S1–S9 built with tests in #382; an independent review's three gaps fixed in the same PR.

## Requirements

- S1. When Gmail answers "slow down" (HTTP 429, or 403 with `rateLimitExceeded`,
  `userRateLimitExceeded`, `quotaExceeded` or `RESOURCE_EXHAUSTED`), Gmail sync answers
  `rate_limited` and Network says to try again in a few minutes. Only a revoked scope asks the
  member to reconnect.
- S2. A meeting note with a date but no time counts as past or today by the member's own day: the
  Network view sends the browser's time zone, so tomorrow's all-day meeting is never "past" late
  in the day. Without a zone, or with one the server doesn't know, the old rule (UTC+14) stays.
- S3. A People profile saved before the single-line rule, with a tab or line break in a field,
  still shows: reading turns those characters into spaces instead of hiding the person.
- S4. An invitation photo that falls back to JPEG is put on white first, so a see-through picture
  never turns black.
- S5. Gmail sync skips sent mail with any Bcc, as it skips Cc: Bcc'd people never become contacts
  and Bcc'd mail isn't a one-to-one conversation.
- S6. Web research in People: a check that spent allowance and failed waits a day before that
  person is tried again, instead of spending again on every visit. Another check running for the
  member (or too many at once) answers `busy`, which the page shows as such, never as done or
  paused. A used-up allowance still pauses, and an outage (no answer came back, so nothing was spent) says research isn't reachable; neither marks anyone checked.
- S7. A teammate's calendar (an address at the instance's domain, or another member's address)
  never offers "All meetings on this calendar", and the server ignores that choice for it. Opening
  the app refreshes an already registered member's saved details (addresses, name) for
  background calendar sync and member lists, without enrolling anyone new. The sync itself applies the
  teammate rule too, so an "All meetings" choice saved earlier never takes a colleague's calendar.
- S8. iPhone: a Voice note Home Screen shortcut that arrives while listening is still starting
  waits and runs once it has started, instead of being dropped on a cold start.
- S9. History hides the `Hotsauce-Via` trailer only in the last paragraph, where the server writes
  trailers; a Via line a person typed in the body stays.

## Not doing (owner's call, 2026-12-16)

- The Mac app keeps its RSA signing certificate until the move to an Apple Developer ID.
- No paid secret scanning on the private ops repo.
- The remaining long-lived CI tokens stay for now.

## Tests

- S1, S5: `apps/server/src/people/network.test.ts`; S1 on the page:
  `apps/web/src/apps/people/PeoplePages.test.tsx`.
- S2, S3: `apps/server/test/integration/people.test.ts`.
- S4: `apps/web/src/apps/forms/invitationImage.test.ts`.
- S6: `apps/server/src/people/enrichment.test.ts`; the busy message:
  `apps/web/src/apps/people/PeoplePages.test.tsx`.
- S7: `apps/server/test/integration/calendar.test.ts`, `apps/web/src/routes/SettingsRoute.test.tsx`.
- S8: `apps/ios/HotsauceKit/Tests/HotsauceKitTests/ServerTests.swift` (runs on the iPhone app CI).
- S9: `apps/web/src/components/HistoryPanel.test.tsx`.
