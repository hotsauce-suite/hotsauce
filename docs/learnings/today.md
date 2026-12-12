# Learnings: Today

- **A stand-in layout must never be editable.** Today first showed the default layout while the saved one loaded, and Edit Today copied whatever was showing. A quick click (or a slow server) saved the default over the member's own layout. Hold editing until the real layout arrives, and make a failed load read-only.
- **`<Component />` is always truthy.** `const body = <TileBody />` followed by `body ? … : null` never hides anything, even when `TileBody` returns null. That left an empty wrapper (a 20 px gap) at the top of a column. Decide "hidden today" with a plain function before you make the element.
- **Capture `fetch` lazily in services that tests stub.** `deps.fetch ?? fetch` binds the real fetch when the app is built, so a later `vi.spyOn(globalThis, 'fetch')` doesn't take effect and the test quietly hits the network (here MET Norway really answered, which hid the bug). Use `(i, o) => globalThis.fetch(i, o)`.
- **MET Norway's Locationforecast is reachable from the cloud sandbox and needs no key.** It wants an identifying User-Agent and at most 4 decimals. It throttles per User-Agent, so a self-hosted instance's whole user base shares one budget: rate limit per member and cache failures.
- **`pointer-events-none` isn't "can't use".** Tab still reaches the links and inputs inside. Use `inert` (React 19 takes it as a boolean) for anything shown but not usable, such as tiles in edit mode.
- **Biome on main flags pre-existing problems** in `site/public/index.html`, `ramble.test.ts` and `briefHandlers.ts`. Lint the files you touched to see your own state, and don't "fix" theirs in a feature PR.

## Weather location (2026-11-14)

- **WebKit in a Mac app never asks for location.** `navigator.geolocation` in a WKWebView on macOS
  is turned down silently unless the app answers a private delegate call, and without a location
  usage description macOS has nothing to show. The Mac app answers the page itself
  (`hearthLocation` bridge, CoreLocation) instead of relying on that private API; check for the
  bridge before calling the browser's geolocation.
- **A refused permission must change the button, not repeat the request.** Retrying
  `getCurrentPosition` after a browser block fails instantly and looks like a dead click. Offer a
  way that doesn't need the permission (a typed city), and say where the switch is.
- **Don't open System Settings right after the person said no** in macOS's prompt. Open it only when
  the refusal is old and they asked again.
- **Old clients outlive the fix.** Detect a Mac app without the new bridge (it still has its
  sign-in bridge) and tell the member to update, rather than looping on a request it can't make.
- **On macOS, `requestWhenInUseAuthorization()` alone may never show the prompt.** The first
  Mac build waited on it and the owner saw nothing. Ask for a position (`requestLocation()`) at
  the same time: that reliably brings up the prompt and answers once they decide. The app now
  keeps its last steps in `defaults read dev.hotsauce.dictate locationSteps` for diagnosis.

## Free arranging on phones (2026-11-14)

- **A stacked layout is one list to the person, whatever the data says.** Below `lg` the two
  columns stack, so "move up" stopping at the top of the right column looked like a wall in the
  middle of the page. When a responsive layout changes what "next" means, the controls must follow
  what's on screen, not the stored structure. Swapping in the flat list while keeping each column's
  length keeps the desktop layout balanced.
- **A move across the break that only changes columns is invisible.** The first version moved the
  last left tile to the top of the right column: the phone order didn't change at all. Test
  stacked moves against the flat order, for every split, not against column contents.
- **HTML drag and drop is not a touch API.** iOS and Android won't drag a `draggable` element with a
  finger reliably. Use pointer events on a `touch-action: none` handle (the rest of the tile still
  scrolls the page), track one `pointerId`, use `elementFromPoint` for the target, and keep the last
  target when the finger is over a gap or the pinned bar, or letting go there silently drops
  nothing. Add `select-none` and `-webkit-touch-callout: none` near the handle: a long press that
  selects text cancels the pointer on iOS.
- **The dragged tile scrolls away from the finger.** Auto-scroll is needed for "free", and then the
  tile itself leaves the screen; a name tag that follows the finger keeps it clear what's held.
- **Real touch drags in Playwright:** CDP `Input.dispatchTouchEvent` (touchStart, touchMove,
  touchEnd) produces real pointer events with `pointerType: 'touch'` in Chromium; `page.touchscreen`
  only taps. It doesn't cover WebKit, so check iOS on a device.
- **This sandbox's Playwright browser path differs from the repo's pinned version.** A local,
  git-excluded config that spreads `playwright.config.ts` and sets
  `launchOptions.executablePath: '/opt/pw-browsers/chromium'` runs the e2e suite without a download.

## Getting started tile (2026-11-16)

- **A first-run prompt doesn't need its own state if it can be a thing the member already owns.**
  Getting started is a Today tile, so "skip" is removing a tile and "replay" is adding it back.
  The only new fact stored is a mark on a layout saved without the tile, and the serializer works
  that mark out from the tiles, so no caller can get it wrong.
- **"Offer it to everyone once" needs a way to tell "never saw it" from "removed it".** A saved
  layout without the tile is both. Writing the mark on every save from now on makes the files with
  neither tile nor mark exactly the ones from before the feature.
- **Calendars connect through Google sign-in; there is no connect button to send people to.** A
  member who signs in with an emailed code can't connect one. `meetings.connected` (false only for
  a missing grant) lets the page word that as a first step and keep "Google is down" as an error.
- **Adding to the default layout breaks every test that counts tiles.** Those tests are about a
  member arranging Today, so they now start by saving a layout (`todayApi.saveLayout(...)` in a
  `beforeEach`), which is what a member who hid the tile has. Put the new tile's own tests in a
  new file.
- **A step that ticks itself must know when it doesn't know.** `done: null` while a request is out
  keeps "all done" from firing on a guess, and a failed lookup counts as not done, never as done.
- **`src/routes/FeedbackScreenshots.test.tsx` (S7) times out in the cloud sandbox on unchanged
  main.** It passes in CI.
- **A setting that points at a doc should be resolved when read, not when saved.** The start-here
  doc is stored as a path and looked up on each read, so its title is always current and a doc
  that was deleted or moved reads as "none" (the step falls back to Docs) instead of a dead link.
  It doesn't follow a rename; the admin picks it again.
- **Pasting the doc's address beats building a doc picker** for a field one admin fills once. The
  server takes a full link or a bare address and says how to get one when it isn't a doc.
- **The Docs page opens in the editor**, so a browser test that opens a doc should look for the
  doc's text, not a heading role.
- **`page.waitForResponse` matches a request already on its way.** The journey test waited for
  "a layout PUT" before clicking, and on a slow runner got the answer to the save made a moment
  earlier, then reloaded and cut off the save it meant. It failed on every open pull request at
  once while passing locally. Match the request's body, not just its address.
- **That test was also pointing at a real race**: two saves in flight, and the older answer
  replaced the newer state. Today's saves now go out one at a time and only the newest answer is
  shown.
- **A browser test that changes a workspace-wide setting collides with itself** under
  `--repeat-each` with two workers. Run such a spec with `--workers=1` when repeating it.
- **hotsauce.work now redirects `/help/<page>.html` to `/help/<page>`.** A check of a help page
  after a site deploy needs `curl -L`, or it reads the empty redirect and reports the text missing.

## Weather forecast (2026-11-17)

- MET's compact forecast has no daily highs and lows and no 6-hour min/max: points are hourly
  for about 60 hours, then every 6 hours. A far-off day's high and low come from four samples, so
  they read a little milder than a full-day forecast. Good enough for a glance; don't promise more.
- Precipitation sits on each point for the period after it (1 hour or 6 hours). Pick the figure
  by the step to the next point, or a day's total double-counts where MET switches step.
- Group days in the browser, not on the server: the server doesn't know the member's time zone,
  and the cached answer is shared by everyone at that place.
- The demo's chip and its forecast come from one generated series, so they always agree. A fixed
  sample temperature next to a generated forecast looked broken in the first screenshot.
- After `pnpm install` in a fresh container, build `@hotsauce/format` before running web tests,
  or Vite can't resolve it.

## The sky (2026-11-19, docs/PLAN-today-sky.md)

- The usual sunrise formula (suncalc's) picks the solar noon nearest the instant you give it, not
  the calendar day. Just after midnight, west of a zone's centre or in summer time, that is
  yesterday, and a value memoized per day then shows night all day. Always pass the local day's
  noon. Tests with midday UTC instants hide this; test 00:05 local.
- `color-mix(in oklab, sky N%, var(--paper))` makes any theme get a matching sky for free, but
  dark text over a 55% night sky in the light theme fell to 1.6:1. Keep day mixes near 25 to 30%
  and give the night band its own light `--ink` tokens. Check the numbers with a small oklab
  script rather than by eye.
- A `title` hover target placed before the text in the DOM is covered by it; give it `z-10`.
- Playwright's `clock.install` stalls the mocked app; `clock.setFixedTime` freezes Date only and
  is enough for time-of-day screenshots.

## The welcome tour and Hotsauce 101 (2026-11-19)

- **Driver.js's popover reads the next step's text before its re-render finishes.** An e2e test that read the progress text and then clicked Next raced to Done early. Wait for "N of total" before each click; and give Driver ~500 ms after it opens before arrow keys, which it ignores mid-transition.
- **A first-run card breaks every other test.** Default the mock API's tour to "seen", let the live demo keep its own seen flag in localStorage, and have the e2e `signIn` mark the tour seen unless a test asks for it.
- **One list for the site and the app.** `site/public/apps.json` feeds both hotsauce.work's app windows (`node site/sync-apps.mjs`) and Settings → Hotsauce 101; `site/apps.test.js` fails when they drift or a card or loop is missing. The app imports the loops with `import.meta.glob('…/video/apps/*', { query: '?url' })`, so Vite fingerprints them and the PWA precache (js/css/svg/png only) leaves them out.
- **Tables has no in-browser mock**, so its demo window has no "Try it yourself" and its loop was filmed against the dev server (import a CSV before `startCapture`).

## Needs you (2026-12-11)

- **A due date is a day in the member's zone, but the server only knows the date.** Timing a due
  item at midnight UTC broke Later for anyone east of UTC (their "now" is still the day before in
  UTC). Time it from the first moment the day exists anywhere (`dueDayStart`, UTC+14) instead of
  sending a zone. And a due date may carry a time (`2026-12-11T14:00`): slice the day first, or
  `new Date(NaN).toISOString()` throws and the whole list 500s.
- **Done that completes a repeating task can't be undone by reopening it.** Completing moves it
  to its next date and leaves it open, so `reopen` is a no-op. The item says `repeats`, and its
  toast has no Undo.
- **A mark that something else also hides by needs one meaning.** Form answers first hid on the
  later of "seen" and "done", so Undo (which clears done) left them hidden. Use Done only, and
  have every way of opening the answers (Today, the Forms app, the Mac menu) mark Done.
- **Anything a Mac polls every 30 s, and every Today reloads on each team commit, needs a shared
  cache with a floor.** Keyed by team head alone, autosaves made it miss nearly every time. Reuse
  the history for a minute, share the read in flight, and never cache a failed read.
- **Mark keys need a colon.** A key like `updates` is also a valid item id; `updates:all` can't be.
- The demo's sample items should point at real demo pages (the seeded form, not `/forms`), so a
  click in the live demo lands somewhere and a test can follow it.

## The sky in 3D (Dec 2026)
- **Test a WebGL scene's handover, not its pixels.** jsdom has no WebGL, so `vi.mock('./Sky3D')` with a stand-in that records its props lets a test check what the scene is given, the flat-to-3D handover on `onReady` and the way back on `onFail`. Put the maths (wind drift, moon lighting, counts) in a plain module and property-test it.
- **Let lighting draw the moon's phase.** A sphere lit by a directional light from `(sin 2πa, 0, −cos 2πa)` shows exactly the lit share `(1 − cos 2πa)/2`, so the 3D moon agrees with the flat one's numbers without drawing a crescent by hand. Add a bluish ambient light (earthshine) or the dark side reads as a black hole near new moon.
- **Use a y-up orthographic camera for lit meshes.** The snow's y-down camera (`top 0, bottom H`) flips triangle winding, which culls a sphere's front faces. For lit 3D objects use `OrthographicCamera(0, W, 0, −H)` and place things at `y = −pixels`.
- **Screenshot the 3D path headless by bypassing the software check locally.** The software-graphics fallback means headless Chromium always shows the flat sky; to look at the 3D one, temporarily make `softwareGraphics()` return false, run with `--use-gl=angle --use-angle=swiftshader`, and put it back. The demo's weather is answered by MSW in the page, so `page.route` never sees it; change the mock locally to try other weather.
- **Fade the canvas edge nearest the words.** Clouds wrapping across a box that ends mid-band leave a hard line; a CSS `mask-image` gradient on the canvas host hides it without any drawing code.

## More tiles and Quick actions (2026-12-11)

- **A short Add tile menu is not a bug.** It lists only tiles that aren't on the page (plus
  repeatable ones), so a member with a full Today sees five. Check the saved layout before
  assuming tiles were dropped.
- **Shortcuts should run the Command-K entry, not copy it.** Quick actions looks commands up with
  `allCommands()` by id (`new-meeting`, `new-doc`…), so a button can't drift from Command-K; a
  route fallback covers pages shown outside the shell.
- **Mechanics tests shouldn't use the default layout as their fixture.** Changing the default
  broke a dozen arranging tests whose real subject was moving tiles. They now use a fixed
  "classic" layout; the default has its own test.
- **Two quick checklist ticks conflict with yourself** unless saves are queued and each carries
  the version the last one wrote (as the Notes board does). The mock enforces `baseBlobOid`, so a
  double-tick test catches it.
- **Only a 404 means a pinned thing is gone.** Treating every failed load as "deleted" would
  offer to replace the member's choice whenever a phone drops signal.
- **Don't fetch audio on mount in a tile.** A blob fetch ignores `preload="none"`; load on Play.
- **Snow ledges check the whole top edge** of a panel (`snowLedges.ts`): sampling only the middle
  drew a ledge across a menu that covered one end of Today's sky.
- **"Who's waiting" needs no new data.** Both directions come from comments already in the team
  space plus task frontmatter (`docs/PLAN-waiting.md`): a reply is a later comment by the person
  named. A nudge is an ordinary comment, so push, For you and the Mac notification come for free,
  and the wait restarts because the nudge is the newest mention.
- **A due date and the 3-workday clock must combine, not replace each other.** The first cut let
  a past due date alone decide readiness, so Nudge on a late task posted a comment and the row came
  straight back. A mention made after the due date now restarts the 3 workdays. The demo mock hid
  this (it drops the row on nudge); the independent review caught it.
- **Adding a starter recipe breaks every test that pins the starter list** (Ask chips, the slash
  menu, the Mac bridge payload, the meetings Ask page). Search for `prep-my-day` before adding one.
- **Locally, e2e may need `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium`** when the bundled
  headless shell version doesn't match the sandbox's.
