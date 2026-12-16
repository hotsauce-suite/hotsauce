# Seasonal touches

## Status
Dec 16: Morgan said "yes" to snow that fills a panel in about ten minutes instead of thirty, starts
each panel with a light layer, and stays on its panels when he switches apps and comes back during
the same visit (thread "Make snow pile up faster and stay"): S11 changed, S17 added.
Dec 14: Morgan reported the snow on panels jittering up and down while scrolling (thread "Fix snow
jittering while scrolling"); fixed by S16.
Winter set shipped in 0.84.0 (hotsauce #276, 2026-12-10); the Mac Dock snow cap (S9) in 0.84.1
(#277). Realistic snow on three.js (S10 to S14) in progress, same thread ("Suggest seasonal design
touches"): Morgan asked for snow that piles up on the curved edges, builds up and falls off, said
"consider three.js", then "yes" to: one shared three.js layer, about half an hour to fill, a fresh
start each time the app opens, clumps that land below, the pointer pushing snow off; and "the
snowflakes are a bit large/distracting", so flakes are smaller and most pass behind the panels.
Prototype and the three.js ideas: https://claude.ai/artifact/9KYwuLvcsDLsfCcqnTzmbm. Next three.js
work, each its own thread, one at a time: Today's sky in 3D, Pepper in 3D, Year in review as a
landscape. Morgan said yes to
every recommendation on the ideas page, with one change: "more animations everywhere is fine", so
snow falls over the whole app, not only Today's sky. Other seasons (spring petals, summer
fireflies, autumn leaves, Halloween, New Year confetti, the shortest day) come later, one at a
time, a few weeks before each starts.

## What
Small, quiet touches that make Hotsauce feel like it knows the time of year. Web and the Mac app
(the app shows the same page; its Dock icon gets its own touch, S9).

## Requirements
- **S1** One setting per member, saved across sessions and devices in the account store and cached locally: Auto (default), Still, Off, in Settings → Appearance beside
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
- **S10** The snow is drawn with three.js where the browser can draw 3D, loaded only while it snows
  (its own file, about 150 KB, fetched once). Without 3D, with 3D drawn in software (no graphics
  chip), or if three.js can't load, errors or loses its context, the flat snow (S3 to S6) takes
  over. It is not part of the offline download. Snow rests on each panel's real top edge, rounded
  corners included. Tests: `snowPhysics.test.ts` (the edge), `Snowfall.test.tsx` (the fallback),
  `gpu.test.ts` (software 3D), `precache.test.ts` (not downloaded up front).
- **S11** Snow builds up as flakes land: about ten minutes of steady snow fills a panel to its
  deepest (14 pixels, so it never covers a title); a snow day (S4) fills twice as fast. A panel the
  snow reaches for the first time starts with a light, settled layer (about a quarter full), not
  bare (Still still shows full drifts, S5). Was half an hour from a bare panel until Dec 16.
  Tests: `snowPhysics.test.ts`.
- **S12** Snow steeper than it can hold slides down the rounded corners; what gathers at either end
  leans out over the edge until a clump breaks off. Clumps fall, burst into powder and add to the
  panel they land on. No snow is lost or made up along the way. Tests: `snowPhysics.test.ts`.
- **S13** Moving the pointer through a drift pushes the snow off, and it falls. Tests:
  `snowPhysics.test.ts`.
- **S14** Flakes are small (1.4 to 2.9 pixels) and most pass behind the panels: only about one in
  eight shows in front of a panel, and a flake shows again just above a panel's top edge as it
  lands. Checked in a real browser (`Snow3D.tsx`; jsdom has no 3D).
- **S15** On a light page the snow shows: flakes take a slate tint and are a little bigger, and drifts get a firm outline and a darker shadow; dark pages keep white snow. It follows a change of look while it snows. Needs you on Today is a ledge too. Test: `Snowfall.test.tsx` (S15).
- **S16** Drifts stay on their panels while the page scrolls: the frame after any scroll draws
  them where the panels are now, on Still and between snow steps too, in the flat and the 3D snow.
  Before, they caught up only on the 30-a-second snow steps (every other frame at 60 Hz, every
  fourth at 120 Hz) or, on Still, 120 ms after the scroll, so they shook. Tests:
  `Snowfall.test.tsx` (S16), `snowLedges.test.ts` (followScroll); checked per frame in a real
  browser during a smooth scroll (flat on Auto and Still, 3D on Still; 3D on Auto checked to keep
  drawing in 3D through scrolling). Threaded scrolling can still put a busy page a frame ahead.
- **S17** Each panel's snow stays on it for the whole visit: switching to another app and back
  finds the same snow on the same panels, in the flat and the 3D snow, until the page reloads or
  the app quits. Snow is kept by the open app and the panel's place on the page, not by the panel
  itself, since switching apps replaces the panels; the same spot in another app has its own snow.
  At most 200 panels are remembered. Choosing Still clears it. Tests: `snowMemory.test.ts`.

## Pieces
- `apps/web/src/lib/seasons.ts`: dates, hemisphere, the stored choice and the look in effect.
- `apps/web/src/components/seasonal/`: `SeasonalTouches` (mounted once in the app shell; paints
  `data-season`, `data-seasonal` on `<html>`), `Snowfall` (picks `Snow3D` or `FlatSnow`; one
  canvas, `data-snow="3d"` or `"flat"`), `Snow3D` (three.js, lazy), `snowPhysics.ts` (piles,
  sliding, clumps), `snowDrift.ts` (the flat snow's maths), `snowLedges.ts` (which panels take
  snow), `StringLights`.
- `apps/web/src/styles/seasonal.css`: frost and lights.
- Mac app: `DictateCore/SeasonBridge.swift` (message, snow outline on the 1024-point icon grid),
  `HotsauceDictate/DockSnow.swift` (draws it over the app's icon); web side `seasonal/mac.ts`.
- Elements opt in with `data-snow-ledge` (snow settles on top) and `data-frost` (frost corners).
