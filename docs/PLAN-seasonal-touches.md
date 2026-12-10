# Seasonal touches

## Status
Winter set shipped in 0.84.0 (hotsauce #276, 2026-12-10); the Mac Dock snow cap (S9) follows in
its own PR (thread "Suggest seasonal design touches"). Morgan said yes to
every recommendation on the ideas page, with one change: "more animations everywhere is fine", so
snow falls over the whole app, not only Today's sky. Other seasons (spring petals, summer
fireflies, autumn leaves, Halloween, New Year confetti, the shortest day) come later, one at a
time, a few weeks before each starts.

## What
Small, quiet touches that make Hotsauce feel like it knows the time of year. Web and the Mac app
(the app shows the same page; its Dock icon gets its own touch, S9).

## Requirements
- **S1** One setting, per device: Auto (default), Still, Off, in Settings → Appearance beside
  Pepper. Auto behaves like Still when the device asks for less motion. Turning Pepper and the
  small touches off (the existing switch) turns the seasons off too. The command menu has
  "Turn off seasonal touches" / "Turn on seasonal touches". Tests: `lib/seasons.test.ts`,
  `components/seasonal/SeasonalTouches.test.tsx`.
- **S2** Winter is Dec 1 to Feb 28/29 north of the equator and Jun 1 to Aug 31 south of it, by
  the latitude Today's sky uses (device weather place, else the team's place, else north).
  String lights hang Dec 10 to Jan 6 everywhere. Outside those dates nothing is added.
  Tests: `lib/seasons.test.ts` (fast-check).
- **S3** In winter on Auto, snow falls over the whole window, never catching the pointer, and
  settles on the tops of panels: Today's tiles, the Ask boxes, the command menu. Drifts grow to
  a small cap, round off at the corners, and brush away under the pointer. Tests:
  `components/seasonal/snowDrift.test.ts` (fast-check), browser check.
- **S4** It snows harder when the weather Today shows says snow or sleet. Tests:
  `lib/seasons.test.ts`.
- **S5** On Still the drifts are drawn once, full, and nothing falls or twinkles.
  Tests: `components/seasonal/SeasonalTouches.test.tsx`.
- **S6** Snow pauses (nothing drawn each frame) while the tab is hidden, while a meeting is
  recording, and after 2 minutes with no pointer or key; it picks up again on the next input.
  At most 60 flakes (120 on a snow day), 30 frames a second. Tests:
  `components/seasonal/snowDrift.test.ts` (counts), `Snowfall.test.tsx` (no frames while paused,
  idle or Still), `SeasonalTouches.test.tsx` (recording).
- **S7** An empty Ask box left alone (not focused) for 20 seconds frosts over from its corners; clicking into it melts it.
  Pure CSS, no script. Tests: `components/seasonal/SeasonalTouches.test.tsx` (marked boxes), browser check.
- **S8** Pepper wears a knit hat and scarf in winter; a string of bulbs in the Hotsauce colours
  hangs along the top of the window and twinkles slowly (still on Still).
  Tests: `SeasonalTouches.test.tsx`.
- **S9** The Mac app's Dock icon wears a cap of snow in winter, and drops it when the setting is
  Off. The page posts `{winter}` to the app's `hotsauceSeason` handler; the app draws the snow
  over its own icon (nothing saved, the page says it again on every load). Tests:
  `SeasonBridgeTests.swift` (message, snow outline), `SeasonalTouches.test.tsx` (what the page posts).

## Pieces
- `apps/web/src/lib/seasons.ts`: dates, hemisphere, the stored choice and the look in effect.
- `apps/web/src/components/seasonal/`: `SeasonalTouches` (mounted once in the app shell; paints
  `data-season`, `data-seasonal`, `data-lights` on `<html>`), `Snowfall` (one canvas),
  `snowDrift.ts` (pure drift maths), `StringLights`.
- `apps/web/src/styles/seasonal.css`: frost and lights.
- Mac app: `DictateCore/SeasonBridge.swift` (message, snow outline on the 1024-point icon grid),
  `HotsauceDictate/DockSnow.swift` (draws it over the app's icon); web side `seasonal/mac.ts`.
- Elements opt in with `data-snow-ledge` (snow settles on top) and `data-frost` (frost corners).
