# Plan: everyone's feedback and the board link

## Status

Built 2026-12-21. Asked for by the owner: "in the feedback screen add a link to the GitHub feedback
board" and "also show all feedback from all users, not just the current user".

## What and why

Send feedback showed each member only what they had sent, and nothing pointed at the board where the
team sorts it. Members now see the whole team's feedback, and an instance can link its board.

## Requirements

- **R1** `FEEDBACK_BOARD_URL` (optional, `https://` only) is the board's address. `GET
  /api/feedback/status` returns it as `boardUrl` while feedback is on, else `null`. The address is
  an instance's own setting, never in the code.
- **R2** `GET /api/feedback/all` (signed-in session only, like the rest of feedback) lists every
  feedback item, newest first, each with `from` (the sender's name as filed) and `mine`. The team's
  question is included only on the member's own items, since only the sender can answer it
  (`POST /:number/reply` stays sender-only). `GET /api/feedback/mine` stays for older clients.
- **R3** The page shows **Open the feedback board** under its intro when `boardUrl` is set, opening
  in a new window. The Mac app opens it in the browser (its router sends other sites out).
- **R4** Under the form, **Everyone** (first) and **Yours** tabs. Each row says who sent it ("you"
  for your own); the question and answer box show only on your own items, and someone else's item
  waiting on its sender says "Waiting on the sender". A line says everyone can see each item's
  title, sender and status. The sender's name is read only from the meta line outside the fenced
  member text, so nobody can pose as someone else.

## Tests

R1, R2: `apps/server/src/feedback/feedback.test.ts`, `apps/server/test/integration/feedback.test.ts`.
R3, R4: `apps/web/src/routes/FeedbackRoute.test.tsx`; the journey in `e2e/feedback.spec.ts`.
