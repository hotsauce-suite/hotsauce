# Send feedback: learnings

- **Picturing the page in the browser (modern-screenshot).** The body's background carries a
  grain texture drawn by an inline SVG noise filter. The DOM-to-image clone renders that rect
  without its filter, so it fills the page solid black. The picture keeps the body's colour
  (`backgroundColor`) and drops `backgroundImage` on the clone. The clone also picked up an 8 px
  default body margin from its `foreignObject` wrapper; `style: { margin: '0' }` fixes it. Look
  at a real capture before trusting one: the e2e tests passed with the black picture.
- **Navigate only after the picture, and never wait long.** The clone walks the live DOM
  asynchronously, so navigating first pictures half of each page. `openFeedback()` waits at most
  1.5 s and throws away a late picture. A menu or sheet that opened Send feedback is closed first,
  and the capture waits two animation frames so it is gone from the picture.
- **Big multipart bodies.** The global 12 MB request cap runs before routes, so a route that needs
  more (three 5 MB screenshots) has to be exempted in `limitBody()` and set its own `bodyLimit`.
  Keep the JSON shape for requests without files, and put the same JSON in a `payload` field for
  multipart, so one schema checks both.
- **Check pictures by their bytes**, not the declared type: an SVG named `x.png` with
  `image/png` is still an SVG. `sniffImage()` reads PNG, JPEG, GIF and WebP signatures.
- **Files in the feedback repo are commits on its default branch.** If that repo is also the
  code repo, each one would start CI or a deploy, so the commit message carries `[skip ci]`.
- **What the independent review caught** (worth checking in any upload feature): the rate limit
  ran only after a 16 MB body was read into memory (now checked first, without using a turn); no
  timeout on the GitHub upload, so a slow GitHub could lose the feedback; mutating a ref inside a
  React state updater (StrictMode runs updaters twice, so a removal freed two slots); an object
  URL made in `useMemo` and revoked in an effect (StrictMode's re-mount revokes the one still
  shown); a picture shrinking when the form was cleared came back later; and a paste handler
  that swallowed text, because copying spreadsheet cells puts a picture of them on the clipboard
  too.
- **React StrictMode renders state initialisers twice**, so the form reads the held page picture
  without using it up, and clears it after sending.

## Duplicate check (2026-12-05)

- **Any comment the server posts with the feedback token reads as the team's.** The token belongs
  to a person, so GitHub marks its comments OWNER or MEMBER, and "Your feedback" shows the latest
  team comment as the team's question. Every comment the server writes needs a marker that
  `mine()` filters out (`REPLY_MARKER`, `DUPLICATE_MARKER`); a new kind of server comment needs
  its own marker added to that filter.
- **Let the model pick numbers, never write text.** The check posts only our own template with
  titles through `plain()`; the model's answer is parsed down to issue numbers it was offered.
  Prompt injection in a report can then only steer which items get linked: at worst a member
  could plant up to three templated "Also reported by" notes per send (the 10-an-hour send limit
  bounds it), which is clean-up work, not a leak.
- **Look for duplicates in what was filed seconds ago, not only in GitHub's list.** GitHub's issue
  list lags a new issue by seconds, and the most common duplicate is several members hitting the
  same outage at once. `#list()` merges the just-filed items; the cached GitHub list alone missed
  them (caught by the independent review).
- **Background work must not fill a shared cache.** The first version reused the 30 s issue-list
  cache, so a team question added just after a send stayed hidden from the sender; the
  integration test for "Your feedback" caught it in CI. The check now fetches its own list.
- **Bodies edited on GitHub come back with CRLF.** Anything parsing an issue body should accept
  `\r?\n`.
- **Run background work after answering, and give tests a way to wait.** `Feedback.settled()`
  waits for running checks, so tests stay deterministic without slowing the member's submit.
- **No embeddings needed at this size.** A few dozen open items fit in one Haiku call; titles and
  the summary block (`summaryOf`) are enough, and keep the submitter tag and screenshots out.
- The server package has no fast-check; a small seeded loop does the property test instead of
  adding a dependency.

## Showing feedback to everyone (2026-12-21)

- The sender's name lives only in the issue body's meta line, and the member's own summary and
  words sit above and below it in fences. A plain `**From:**` regex over the body read a name a
  member typed into their text, so anyone could post as someone else. Read structured lines only
  outside fenced member text (`senderOf`), and test with the marker inside the text.
- Turning a private list public also publishes everything already in it. Say so on the page.
- Local e2e here needs `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium`: the repo pins a newer
  Playwright than the container's browser.
- Two generated copies trail doc edits: after changing `docs/ui-guide/` run
  `UPDATE_UI_GUIDE=1 pnpm exec vitest run --project web apps/web/src/guide/uiGuide.test.ts`, and
  after changing a help article run `node scripts/update-help-keywords.mjs`. CI's unit job fails
  on either.
