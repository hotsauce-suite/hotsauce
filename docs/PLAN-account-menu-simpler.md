# Plan: a simpler account menu

**Status:** built, in review (Dec 9, 2026). Web and the Mac app (which shows the web app) get it in
the same release.

Morgan, Dec 9: "the account menu is a bit convoluted". A design review
(https://claude.ai/artifact/5FppsM96sokwJowpceKSpL) found four jobs in one flat list (who you are,
how it looks, where to go, help) across 15 rows with six kinds of right-hand edge. Morgan's answer:
"still too busy. change theme to just a light/dark switch with a 'more' button. same for music:
on/off/more. remove breaks from this menu, keep it in settings. keep the settings shortcut. use the
collapsible help/feedback menu."

Shared files: `apps/web/src/components/AppRail.tsx`, `Menu.tsx`, `music/MusicPanel.tsx`, the help
center pages and the tour-video shots. No server change.

## The menu, top to bottom

Face (click to change the photo), name, email · Theme: Light / Dark · More · Music switch · More ·
divider · Settings (g s) · Help and feedback ▸ (What's new, Help center, Take the tour, Keyboard
shortcuts, Send feedback, Get the Mac app) · divider · versions.

## Requirements (each maps to a test)

- S1. The menu has, in order: the member's face, name and email; Theme; Music; Settings with its
  shortcut; Help and feedback; the versions. *(AppRail.test "S5", e2e app-rail)*
- S2. Theme is a two-way Light and Dark switch that changes the look at once, and a More button
  that opens Settings → Appearance. When the system's look, Follow the sun or a theme of one's own
  is on, neither Light nor Dark is lit and More says which ("System", "Sun", "Your own").
  *(AppRail.test: both "S2" tests and "More themes opens Appearance"; e2e app-rail)*
- S3. Music is one on/off row; a separate arrow opens the track and volume under it, with no second
  play button. The row only adds words when the music is on but not playing (held while recording,
  waiting for a click, couldn't load). *(MusicMenu.test "M2 (S3)"; e2e music M8)*
- S4. Help and feedback starts folded each time the menu opens; it unfolds under itself to What's
  new, Help center (opens the help site), Take the tour, Keyboard shortcuts, Send feedback (where
  feedback is on) and, on a Mac in a browser, Get the Mac app. *(AppRail.test "S4" and both "R11
  Get the Mac app"; e2e feedback, tour, app-rail)*
- S5. Breaks, Edit pinned apps and Sign out are not in the menu. Breaks stay in Settings → General
  and Getting started; pins are edited with the pencil in All apps. *(AppRail.test "S5";
  Breaks.test "B10")*
- S6. The photo's Change and Remove links go: clicking the face changes it, and Remove photo is in
  Settings → General. *(photo.test "R12", "R13"; e2e profile-photo)*
