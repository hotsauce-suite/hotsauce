# Year in review

## Status

Built 2026-12-05 (PR #255): personal and team recaps, Today banner, Meetings link, ⌘K,
Mac Go menu and Dock items, demo data, help and landing page. Every requirement has a test.

Planned 2026-12-05. Decided with the owner (all recommendations accepted, plus the team recap
now): each member's recap is private to them and built only from what they can already see;
it leads with meetings and adds a few lines from the other apps; cards are meetings and hours,
people met, who you met most, busiest month and weekday, longest meeting, a quote of yours picked
by AI and a playful title written by AI; no "top 5%" rank; the quote can be shuffled or hidden;
it shows on Today and in Settings from December 1 to January 31 and from Meetings home and ⌘K all year; the
Mac app gets the same pages plus a Go menu item and a Dock item in season; the year so far with
a picker for earlier years; Save as image per card, nothing posted by itself; and a team recap
built from counts. The idea comes from Granola's "Crunched" (closed source): ideas only, no
code, names or look.

## Why

A year of meetings is a lot of work nobody sees. A recap turns the notes Hotsauce already keeps
into something people enjoy opening and share, and reminds them what Hotsauce did for them.

## How it works

Everything is counted on the server from what is already there: the index's copy of each
meeting note's frontmatter (date, length, attendees, companies), task files (who finished them
and when), the Git history (who added which doc), the clip list, and a new per-member count of
dictations. The language model is asked for two things only, for the personal recap: a playful
title, and which of the member's own transcript lines to quote. Its picks are kept in the
member's personal space (`.hearth/recap/<year>.yaml`), so they survive a reindex and the recap
doesn't change each time it opens. The team recap's one-line headline is kept in the team space
(`.hearth/recap/team-<year>.yaml`).

- `apps/server/src/recap/stats.ts`: pure counting, covered by example-based unit tests.
- `apps/server/src/recap/service.ts`: `Recaps` reads the sources, caches numbers for ten
  minutes per member and year, and writes the AI picks.
- `GET /api/recap?year&tz`, `POST /api/recap/quote { year, action: 'shuffle' | 'hide' | 'show' }`,
  `GET /api/recap/team?year&tz`, `POST /api/me/recap-banner/dismiss { year }`.
- Web: `/meetings/recap` (You and Team tabs), a seasonal banner on Today (dismissed once per
  account in `account.sqlite`), a seasonal link in Settings and Settings search from December 1 to
  January 31, a link on Meetings home, a ⌘K command. Mac app: the same pages in its window, Go →
  Year in Review, and a Dock menu item from December 1 to January 31.

## Requirements

1. R1. `GET /api/recap?year=YYYY&tz=Zone` answers the member's numbers for that calendar year in
   their zone: meetings, minutes, people met (distinct attendee addresses other than their
   own), the three people met most (name and count), companies met and the one met most, the
   busiest month and weekday, the longest meeting (title, minutes, link), the first meeting of
   the year, docs written, tasks done, clips recorded and words dictated. With no year it is
   the current year. `years` lists the years that have any meeting, newest first.
2. R2. A member's meetings are every meeting note in their personal space plus every team-space
   note that lists them as an attendee. Two notes of the same calendar event on the same day
   count once.
3. R3. Only spaces the member can see are read. Another member's personal space never counts
   toward someone's personal recap.
4. R4. The AI title and quote: the title is at most 8 words. The quote is one line the member
   said (a `Me` line of a transcript in their personal space) picked by the model from up to
   300 candidate lines of 6 to 40 words spread across the year, and the answer names the
   meeting and date it came from. The model is told to avoid lines with money, health, people's
   private matters, customer secrets or anything unkind. A pick that isn't one of the candidates
   is refused and the quote is left out.
5. R5. The picks are written once to `.hearth/recap/<year>.yaml` in the member's personal space
   and reused; they are written again when older than 7 days for the current year (past years
   keep theirs). Without the AI key, or with too little to go on (fewer than 5 meetings or no
   candidate lines), the recap still shows every number and leaves out the title or quote.
6. R6. Shuffle picks a different line, never one shown before for that year (up to the last
   50); Hide removes the quote from the page and from saved images until Show. Both are kept in
   the same file.
7. R7. `GET /api/recap/team?year&tz` is for any member and answers counts only: meetings (each
   calendar event once across all spaces), hours, outside people met, companies met and the
   five met most, the busiest month, docs written, tasks done, clips, words dictated and how
   many members were active. It never reads a note's body or a transcript, and never says who
   had which meeting.
8. R8. The team headline is one sentence the model writes from the team counts and the titles
   of docs added to the team space that year; it is kept for 7 days like R5, and left out
   without the AI key.
9. R9. Words dictated: each finished dictation adds its word count to a per-member, per-day
   tally on the volume (`dictation_tally`). The recap shows the line only when it's above zero.
   A Mac dictation that sends several cleanups (early ones before key-up, then the final) sends
   one `dictation_id` on each, so it counts once, with the final words.
10. R10. `/meetings/recap` shows the recap as a run of large cards, one number or story each,
    with You and Team tabs and a year picker. Every card has Save as image, which saves a PNG
    of that card (with the Hotsauce mark and the year, never the member's email). The quote
    card has Shuffle and Hide. Empty years say so plainly.
11. R11. Today shows a banner "Your 2026 in review" from December 1 to January 31 (the year that
    just ended, in January), with Open and a Dismiss button that hides it permanently for that
    year across the member's account (`account.sqlite`). Settings (and Settings search) offers a
    link to the year in review from December 1 to January 31. Meetings home has a "Year in
    review" link all year. ⌘K has "Year in review".
12. R12. The Mac app: the page works in its window (Save as image saves to Downloads), Go → Year
    in Review opens it, and the Dock menu has Year in Review from December 1 to January 31.
13. R13. The demo (demo.hotsauce.work) shows a full sample recap for both tabs.
14. R14. Support materials: STATUS.md, ARCHITECTURE, the landing page's Meetings window, the
    help center's Meetings page and README mention it.

## Slices

1. Server counting (R1–R3, R7, R9) with tests.
2. AI picks (R4–R6, R8) with FakeLLM tests.
3. Web page, banner, link, ⌘K (R10, R11) with component tests; demo data (R13).
4. Mac app (R12); support materials (R14); e2e on the page.
