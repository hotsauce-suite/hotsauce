# Learnings: the app shell's frame

- **The page must never scroll; only panes do.** `html`, `body` and `#root` are the window's height, and each page puts its content in its own `overflow-y-auto` pane. If anything reaches past the window, the whole document scrolls and drags the rail and sidebar up with it, leaving empty space below (Settings → Organization, 0.11.1).
- **`sr-only` is `position: absolute`, and that escapes a scroll pane.** An absolute box is clipped by an `overflow` ancestor only if that ancestor sits between it and its containing block. `<main>` is a containing block (its entrance animation animates `transform`), the pane is inside it, so hidden file inputs deep in a scrolled page hung off `<main>` 1,600 px down. The shell's outer box (`.app-shell`) now has `overflow: clip`; `clip` rather than `hidden` so it can't be scrolled by focus or `scrollIntoView`.
- **Animations count as overflow.** The 6 px slide-in of `<main>` made every page 6 px too tall for 360 ms.
- **Don't stop the page bouncing with `overscroll-behavior: none` on `html`/`body`.** It was tried here and broke a key: Chrome on a Mac sends End (and Page Down) in a text box as "scroll to the end" and, when nothing scrolls, moves the caret instead; with overscroll off on the root the scroll counts as handled and the caret stays put (`e2e/notes.spec.ts` caught it, on a Mac only). Safari's brief bounce of a page that can't scroll snaps back and moves nothing for good, so it's left alone.
- **Don't clip `#root`.** Public pages outside the shell (`/f/`, `/book/`, `/s/`, `/setup`, `/sign-in`) grow with `min-h-full` and scroll the document; clipping `#root` cut them off at one screen. The first attempt did exactly that; a reviewer caught it.
- **Test as an admin.** A member sees a short Organization page, so the bug hid from a test user that wasn't one. `e2e/shell-fit.spec.ts` signs in as the e2e admin and checks every app at laptop and iPad sizes (`shell-fit-mobile.spec.ts` on a phone).
- **Find what overflows by listing positioned boxes past the fold** with their `offsetParent`: an in-flow element past the fold inside a pane is fine; an absolute one whose `offsetParent` sits outside the pane is the culprit.
- **An open single-page app never picks up a new build by itself.** `skipWaiting` + `clientsClaim` swap the service worker, but the page already running keeps its old code, and since it never navigates the browser doesn't even look for the new worker. Ask the server for its release (`/api/health`), and before reloading call `registration.update()` and wait for `controllerchange`, or the reload is served the old cached shell (`lib/appUpdate.ts`).
- **"Would leaving lose something?" already has one answer: `beforeunload`.** Every editor and recorder calls `preventDefault()` on it while dirty or recording, so dispatching a synthetic cancelable `beforeunload` and reading `defaultPrevented` asks all of them at once, including ones added later (`lib/safeToReload.ts`). Ask the live meeting first: its handler also flushes notes. Anything that a reload would cut must add a guard (`hooks/useLeaveGuard.ts`); the dictate button and Ramble had none.
- **Bake the release into the build, not from `/api/health` at boot.** At boot the page may be running a cached old build against a new server, so "the version I saw at boot" would already be the new one and nothing would ever reload.
- **Bake it into `index.html`, not the scripts.** It was a Vite `define`, inlined into the shared `AppShell` chunk; a chunk's hashed name changes when any file it imports is renamed, so every release, even one with no web change, renamed about 100 of the 270 precached files (1.7 MB per device). A separate tiny module doesn't help: its own name changes and cascades the same way. The build now writes `<meta name="hotsauce-version">` into `index.html` (`lib/buildVersion.ts`), which the service worker precaches together with the files it loads, so a version-only release changes only `index.html` and `sw.js`. A real release also rewrites `WHATS_NEW.json`, which the What's new page imports, so it still renames that chunk and the four that load it (about 6 files, 220 KiB raw) instead of about 100; loading the notes from a fixed URL at runtime would remove that last bit.

## Effects on tool switches (switch ripple, Nov 19)

- React Router commits a navigation in a transition, so an effect that reacts to the new route runs
  outside the click. WebKit (Safari, the Mac app's web view) only starts an `AudioContext` inside a
  user gesture: create or resume it from a capture `pointerdown`/`keydown` listener, then play later.
  Chromium tests pass either way, so they won't catch this.
- `/settings` and `/feedback` live in the shell but no app owns them (`ownerOfPath` is null). Anything
  keyed on "the app changed" should skip null rather than treat it as a tool, or Docs → Settings →
  Docs counts as a switch.
- In this cloud container Playwright's pinned headless shell isn't installed; run e2e with
  `PLAYWRIGHT_CHROMIUM=/opt/pw-browsers/chromium` (playwright.config.ts reads it).
- A catch-all `*` route inside the pathless shell layout beats the root-level one, so unknown
  addresses render inside the app. Give it a route `id` and check `useMatches()` for it: otherwise
  `rememberAppLocation` stores `/tasks/typo` and the rail sends people back to the 404. Don't add the
  catch-all to `test/renderApp`: there every route is inside the shell, so a signed-out redirect to
  `/sign-in` lands on it and loops.
- Page shortcuts listen on `window`; a `document` keydown listener runs first and can
  `stopPropagation()` to keep a key (the Konami code's final "a") from also archiving a note.
- Hidden themes can ride the member-theme cache (`custom:<id>` + `hotsauce:custom-theme`), but
  Appearance drops any `custom:` id the account doesn't list, so exempt built-in ids there.
  `chooseTheme('system')` deletes the cached palette: restore a palette after calling it, not before.
- `matchCommands` has a `secret` field: a ⌘K command shown only for an exact phrase, never in the
  empty menu.
- **A whole-window "liquid" effect needs no screenshot.** An SVG `feDisplacementMap` applied with
  `filter: url(#id)` to `#root` bends the live page; move and grow an `feImage` (a canvas-made ring
  normal map) each frame and ease the `scale` down (`lib/liquidWave.ts`). Use
  `color-interpolation-filters="sRGB"` so mid-grey 128 means "still", flood grey under the image so
  outside it nothing moves, and taper the map to grey before its rim or the wave's edge tears.
- **Guard expensive visual effects by measuring, not guessing.** Headless Chromium here (no GPU)
  draws that filter at ~25 fps; WebKit draws it on the CPU. Judge the median of the first few frame
  gaps, stop the effect if slow, and turn it off per browser only after repeated slow runs, with a
  timeout backstop so a hidden tab never leaves the page filtered.
- **renderApp's `asyncUtilTimeout` is 5 s, the same as vitest's test timeout.** A whole-app test
  that waits on a first slow render can run out of time on CI; give such describes 15 s.

## Small-win sounds (Dec 12, PLAN-win-sounds)

- `vi.mock` can't replace a module that `src/test/setup.ts` already imported (setup pulls in
  `api/tasks` and `lib/switchFx` through its resets). Mocking `./client` or `./switchFx` silently
  did nothing. Decouple instead: actions send a window event (`hotsauce:win`, like `cheer()`), the
  shell hook plays it, and `playWin` takes an injectable player. Tests listen for the event.
- jsdom's `document.hidden` is true: a "silent when hidden" check makes every sound test fail
  until you override it with `Object.defineProperty(document, 'hidden', …)`.
- `music().getState().held` means "a recording holds the music", not "music is playing"; use
  `playing` for that.
- Importing anything from `components/DictateButton` into the shell drags the Dictate button
  into the main chunk. Shared Dictate choices live in `lib/dictateChoices.ts`.
- macOS Focus / Do Not Disturb needs `INFocusStatusCenter` plus the restricted communication
  notifications entitlement; not worth risking the signed Mac app for UI sounds.

## iOS / iPhone 14 Safari & PWA (Dec 15)

- **Keep editable inputs at least `16px` on coarse touch devices.** iOS Safari zooms the viewport
  whenever you tap an `<input>`, `<textarea>`, or `<select>` whose computed `font-size` is under
  `16px`, pushing right-side top-bar and tab-bar icons off-screen until the user pinches back out.
  Enforce `font-size: 16px` under `@media (hover: none) and (pointer: coarse)` in `styles/app.css`
  (excluding larger display title fields).
- **Put `env(safe-area-inset-top)` on `.app-shell`, not only `InstallBar`.** With
  `viewport-fit=cover`, a Home Screen PWA starts behind the iPhone notch/Dynamic Island once
  `InstallBar` is installed or dismissed. Apply safe-area insets on `.app-shell`, `MobileDrawer`,
  `AssistantPanel`, `Dialog`, `[cmdk-dialog]`, and `SignInRoute`.
- **Use `dvh` instead of `vh` for mobile sheets and modals.** Safari's collapsible address bar
  makes `vh` taller than the visible viewport (`664px` on iPhone 14), clipping modal footers.
- **CodeMirror's `.cm-content` expands to wide block widgets unless constrained.** Setting
  `flex-shrink: 1; width: 100%; min-width: 0; max-width: min(100%, var(--measure))` on
  `.hotsauce-editor .cm-content` lets `.cm-lp-table-widget` scroll horizontally on its own without
  widening paragraphs or the portaled comments block past 390 px.
- **WebKit needs explicit `to` frames and no opacity-0 delay on mobile drawers.** Always include
  `to { opacity: 1; transform: none; }` on `both`-mode keyframes, and skip opacity fade-in on
  `[role="dialog"] .shell-sidebar` so tapping the menu button never stalls invisible under GPU load.

