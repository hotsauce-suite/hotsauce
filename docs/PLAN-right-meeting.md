# Notes land under the right meeting

## Status

- **State:** Shipped in 0.146.0 (2026-12-29)
- **Owner:** Morgan (product)

## Problem

Two meetings started at the same minute. The Mac app showed a reminder card for each, and the second
replaced the first, so the only card left was for the wrong one. The call card had the same flaw: of
two meetings starting together it took either. Once the notes were saved under the wrong meeting,
the note had no way to change it.

## Requirements

- **R1:** When several meetings start together, the Mac app shows one card listing them, with a button each, and picks none itself. The card that appears when the call starts does the same, with "Another call" for a call that is none of them. Meetings up to a minute apart count as together. [the rule: Mac SuiteRouterTests; the cards: a check on a real Mac]
- **R2:** It doesn't ask when it can tell: the meeting accepted on the reminder, or the one the call window names (its Google Meet code or its name). Only a call's own window counts, by the meeting's whole name, and a tab left open from an earlier meeting doesn't decide. [Mac SuiteRouterTests]
- **R3:** A note linked to a calendar meeting has **Change meeting**, on the web, the phone and the Mac app. [web AttachToMeeting.test, e2e]
- **R4:** Changing it replaces the title, date, attendees, companies and calendar link, and the note's heading when it is still the old meeting's name. What the member typed and the transcript stay; speaker guesses from the old meeting go. [server attach.test, web AttachToMeeting.test, e2e meetings-calendar.spec]
- **R5:** An untouched note is written up again for the new meeting; an edited one asks first, as before. [server attach.test, integration meetings.test]

The file keeps its name, which can still carry the old meeting's.
