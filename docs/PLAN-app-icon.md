# Pick your app icon

## Status
In progress (thread "Let members pick the app icon", Dec 12 2026). Sunflower idea 8. Morgan said
"yes" to the recommended answers to Q1 to Q6 on Dec 12.

## What
Settings → Appearance gets an **App icon** picker. The pick is per device, like light and dark.
It changes the browser tab icon, the icon a phone or computer uses when Hotsauce is installed,
and the Mac app's Dock icon (live).

## Requirements
- **I1** Six choices: Standard (today's look: the bottle alone in the tab, the warm tile when
  installed, the dark tile in the Mac app), Warm, Dark, Spruce, Plain, Seasonal. Standard is the
  default, so nothing changes for anyone who doesn't pick. Tests: `lib/appIcon.test.ts`.
- **I2** Per device: kept in this browser's storage, read again on every load. Tests:
  `lib/appIcon.test.ts`.
- **I3** Seasonal follows the season where the member is (the latitude Today's sky uses): winter
  is the dark tile with a snow cap, spring Spruce, summer Warm, autumn a gold tile. South of the
  equator the seasons swap. Tests: `lib/appIcon.test.ts` (fast-check).
- **I4** Any pick but Standard puts that tile in the browser tab; Standard keeps the bottle alone.
  Tests: `lib/appIcon.test.ts`, browser check.
- **I5** Installed icons: the page's home-screen icon (`apple-touch-icon`) and the install
  manifest point at the pick's pictures (`/icons/<look>/…`, manifest `?icon=<look>`), so the next
  install takes it. The server answers `/manifest.webmanifest?icon=<look>` with that look's icons
  and ignores unknown looks. Tests: `apps/server/src/main` manifest test, `lib/appIcon.test.ts`.
- **I6** The Mac app changes its Dock icon live when the page says so (`hotsauceAppIcon`
  message), keeps the pick across restarts, and still adds the winter snow cap from seasonal
  touches on top. Tests: `AppIconBridgeTests.swift`.
- **I7** The settings card says in one line that installed icons on phones update on the phone's
  own schedule. UI guide and help updated.

## Pictures
`apps/web/scripts/render-app-icons.mjs` draws every look from `public/favicon.svg` into
`public/icons/<look>/` (`tile.svg` for the tab and the picker, `icon-192.png`, `icon-512.png`,
`apple-touch-icon.png`, `icon-maskable-512.png`). The Mac app draws its tiles itself
(`ProductMark.appIcon(pixels:look:)`) from the same colours (`AppIconBridge.Look`).
