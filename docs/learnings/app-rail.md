# Learnings: the app rail

- **Bigger rail items cost apps above the fold.** Going from 20px to 30px icons (and a 68px rail) means a 1280x800 window shows about 8 of 15 apps instead of 12. The scrollbar is hidden, so the list now fades out at the bottom (`data-more` on `rail-apps`) while more apps sit below. Any future size change should check the fold at 800px tall.
- **Bounding boxes are not whole pixels.** Playwright returned 67.99999 for a 4.25rem rail and 30.000001 for a 30px icon. Use `toBeCloseTo` or round before comparing.
- **The cloud sandbox's Chromium doesn't match this repo's Playwright.** Run e2e with `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium` (playwright.config.ts reads it).
- **To look at the demo locally,** `pnpm --filter @hearth/web build:demo` writes `site/public/demo`; serve it with any static server and open `/` (deep links 404 without the site worker's fallback).
- **`e2e/checkins.spec.ts` takes about two minutes** and failed once on a full run while other builds shared the CPU, then passed three times alone. If it fails again, look at its run time before blaming your change.
- **Pinning changed what e2e can click.** Specs that clicked an unpinned app on the rail (Dictate, Clips, Whiteboard) now go through the `openApp(page, id)` fixture, which opens the launcher. Use it for any app that isn't one of the default pins.
- **Module-level stores leak between unit tests.** `apps/pins.ts` keeps the pins in a module variable; `src/test/setup.ts` calls `forgetPins()` after each test, the way the tests already clear localStorage. A new store like it needs the same line.
- **jsdom has no `setPointerCapture` or `elementFromPoint`.** userEvent's click fires pointerdown, so a drag handler that captures the pointer must call it optionally, or every click in edit mode throws.
- **Fewer rail items moved the fold test.** With five pins the list only overflows on a very short window; the fade test now uses 380px tall.
- **Two checkouts running e2e on one Mac share a server.** `reuseExistingServer` is on outside CI, so a second run on port 3999 silently tests the first checkout's build (old icons, no launcher). Run with `E2E_PORT=4099 E2E_SETUP_PORT=4098` when another thread may be testing, and don't run `build:demo` while e2e runs: it rewrites `apps/web/dist` with the mock build.
- **A ResizeObserver on a scrolling list misses new content.** The fade hint (`data-more`) watched only the list's own size, so pinning a tenth app grew `scrollHeight` without telling anyone and the fade never appeared until a scroll or a window resize. A `MutationObserver` on the list's children now re-checks it. Any "more below" hint needs both.
- **Lifting a cap is mostly tests and words.** The six-pin limit lived in four places: the web store's `slice`, the launcher's disabled tiles and help line, the server's zod `.max`, and the help center (getting started, plus its copy in the help home's search text). Grep for the number in words too ("six").
- **The phone bar has its own list.** `pins.ts` now builds both stores from one `pinList` factory (rail: `/api/pins`, phone: `/api/phone-pins`), and `forgetPins()` clears both. A third per-member list of app ids should be one more `pinList` call, not a copy of the store.
- **Drag-to-reorder lives in `usePinDrag`.** The launcher and the Apps sheet share it; jsdom has no `elementFromPoint`, so unit tests stub `document.elementFromPoint` to the target item and fire pointer events, then a click (the click after a drag must not count as a tap).
- **Anything that asked "is this app on the phone bar?" read `onPhoneBar` from the manifests.** That field is gone; the Apps tab now gets the set of ids on the bar as a prop. Grep for the old field name if an older branch merges in.
- **Six tabs fit a 375px phone.** At 62px each, labels up to "Check-ins" and "Briefcast" fit at 10px; e2e mobile checks no label is clipped with five apps plus Apps.
- **A row that grows inside a `Menu` pushed it off the screen.** `Menu` placed itself once, from its first size. The account menu's Music row opens the controls under itself, so `Menu` now places itself again on every resize (a `ResizeObserver`) and scrolls inside when it is taller than the window. Any new menu row that expands gets this for free.
- **A hidden file field outside a menu closes the menu in unit tests, not in browsers.** `userEvent.upload` clicks the field first, which `Menu` takes for a click outside. The real file dialog opens with no pointer event, so tests fire `change` on the field instead (`pick()` in `profile/photo.test.tsx`), and the e2e spec uses the real file chooser to prove the menu stays open.
- **Keep the file field outside the menu.** It is rendered beside the account button, so a pick still lands if the menu was closed while the dialog was open.
- **Removing a rail button is mostly other people's tests.** `settings-link`, `music-button` and `feedback-link` were clicked by seven e2e specs and five unit tests that had nothing to do with the rail. Grep the test ids across `e2e/` and `apps/web/src` before removing a button, and the help center (and its lowercase copy in the help home's search text) for the words "gear" and "music note".
- **The server has no image library, and doesn't need one for avatars.** The browser crops and shrinks with `createImageBitmap` and a canvas; the server only reads the first bytes to decide the type. jsdom has neither, so unit tests stub `createImageBitmap`, `getContext` and `toBlob` and assert the crop rectangle.
- **`title` on a rail entry doubles up with a custom tip.** The native tooltip appears about a second after ours. The entries keep `aria-label` and drop `title`.
- **`--rail-width` is the one number.** The launcher, the side panel and the update note all read it, so widening the rail is a single attribute on `<html>`; nothing else needed to know.
- **`FeedbackScreenshots.test.tsx` S7 is flaky on main** (3 of 5 runs failed on unchanged main, Nov 19: the sent state is awaited for one second after a multipart send). If it fails on your branch, run it alone before blaming your change.
- **`/api/me` has a contract test that lists every field.** `apps/server/test/integration/api.test.ts` compares the whole body with `toEqual`, so a new field on `/api/me` fails integration (which the web unit run doesn't cover). Run `pnpm test:integration` after touching `api/account.ts`.
- **Main moved three times during one review.** Each release that touched Settings or the help pages conflicted in `site/public/help/settings.html` (one long line per section) and `docs/STATUS.md`. Merge main just before asking for checks, and expect those two files.
- **Don't put `aria-current` on the account button.** e2e `app-rail.spec.ts` asserts that no rail entry is `aria-current` on Settings; the lit state is `data-current`.
- **Arrow keys inside a `Menu` belong to whatever has focus.** `Menu` listens on the way down and used to take every ArrowUp/ArrowDown, which broke the music tracks and volume once they moved inside it. It now leaves them alone unless a menu item has focus; `data-menu-extra` keeps an item (the photo button) from being the first focused.
- **A face for anyone is `PersonFace` or `PersonPhoto`** (`profile/MemberFace.tsx`). They read one app-wide list (`profile/memberPhotos.ts`, `GET /api/members/photos`), so a new place that names a member needs one element and no new request. Unit tests reset it in `test/setup.ts`.
- **Sign-in pictures come through `ClerkAuth`'s `onPhoto`.** Clerk says `hasImage: false` for its placeholder avatar; only a real picture is fetched (`?width=256&height=256&fit=crop`), sniffed like an upload and stored with its source address so a changed picture is noticed. Dev sign-in has none, so e2e can't show it; `services.signInPhotos.offer()` is the seam for tests.
- **Small celebrations go through `cheer()`** (`lib/delight.ts`): the pepper listens for it. Call it where something finishes; it does nothing when the pepper is off, asleep or the device asks for less motion.

## Re-recording after the rail changed (Nov 19)

- **A rail change is in every loop, the tour and every README screenshot.** All 19 site loops, the
  narrated tour and 16 screenshots were re-shot in about 40 minutes in a cloud session, following
  `scripts/tour-video/README.md` and the README-screenshot recipe in `website.md`.
- **A shot that clicks something the change moved fails loudly, which is the prompt to fix it.**
  The `feedback` shot pressed the old "Send feedback" rail link; it now opens the account menu
  first. Record every shot with `run.sh` and read the log for the ones that threw.
- **The `clipsPlayer` shot needs `DEMO_CLIP`** (a folder with `composite.mp4` and `thumb.jpg`);
  the first 21 seconds of the fresh `docs.mp4`, scaled to 1920×1080, is enough.
- **Film in the pepper's waking hours.** `TOUR_CLOCK` in the morning keeps it awake; at night it
  sleeps in every frame.
- **When several threads land the same afternoon, the last one re-merges for each of them.** Part
  2 was green three times and conflicted three times in the same help page and `STATUS.md`
  before it merged. Ask the coordinator for a short hold on those files as soon as checks start.

## Making the account menu shorter (Dec 9)

- **Morgan judges a menu by how busy it looks, not by its row count.** A first pass that grouped
  items (10 rows, theme as four icons) was still "too busy"; what he wanted was every row being one
  plain control with a More beside it. Offer the sparest version as one of the options.
- **Fold a group under its row instead of building a flyout submenu.** `Menu` already re-places
  itself when it grows, so Help and feedback opening in place needed no new menu machinery.
- **Arrow keys only reach roles listed in `Menu`'s `ITEMS`.** A `menuitemcheckbox` row (Music) was
  skipped by ArrowDown until it was added there.
- **Removing a menu row is mostly help pages.** Breaks was described in `help/breaks.html`, its
  search text in `help/index.html`, `help/settings.html`, the tour stop and STATUS. Grep the help
  center for the row's name and for "account menu", in both cases.
- **The narrated tour and the long YouTube cut open this menu** (the `feedback` and `breaks`
  shots). The shots are updated; the published videos show the old menu until the next re-cut.

## Grouping the All apps panel (Dec 10, docs/PLAN-app-groups.md)

- Showing pinned apps in the launcher too meant a pinned app appeared three times on a desktop (rail, pinned grid, all-apps grid). The rail already is the pinned list; the launcher only needs the pinned row while editing pins, where drag-to-reorder lives.
- A live options page with working mock panels (search, edit toggle) got a one-word "yes" from Morgan within the hour; static pictures of four options would have needed more back and forth.
- A search box that gets focus on open changes keyboard behaviour around it: Escape must clear a non-empty box before it closes the panel (the panel's document listener already skips `defaultPrevented` keys, so `preventDefault()` in the input is enough), and Enter must ignore an empty box and IME composition (`isComposing`, keyCode 229). Don't autofocus it on phones: the keyboard would cover the sheet.
- `<section aria-labelledby>` turns every group into a landmark; for a few headed lists inside a popover, plain lists labelled by their heading are enough.
- Group colours are four `--tone-*` tokens, set in all three theme blocks of `tokens.css`; `groups.test.ts` counts them, so a fourth theme block would need them too.

## Pepper's size and dance (2026-12-12)
- The pepper (rail/Mascot.tsx) takes a `wide` prop from AppRail; `data-wide` on it drives both the size classes and the CSS dance, so a test can assert the attribute without reading computed animations (jsdom has none).
- To see the app locally with mock data: `VITE_MOCK_API=1 pnpm exec vite` in apps/web, sign in on the dev form with any `@example.test` address, and set `localStorage['hotsauce:rail']='wide'` before load. Headless browsers run in UTC, so pass a `timezoneId` or Pepper may be asleep in your screenshots.
- Changing docs/ui-guide needs `UPDATE_UI_GUIDE=1 pnpm exec vitest run src/guide/uiGuide.test.ts` in apps/web to refresh the server's generated copy.
