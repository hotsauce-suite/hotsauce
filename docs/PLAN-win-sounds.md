# Calm sounds for small wins

Status: built 2026-12-12 (Sunflower idea 7; Morgan "do all 5-9" and "yes" to the four
recommendations on Dec 12). Web and the Mac app (which plays them through its web view).

A short, quiet sound when the member does something small and good: finishes a task, sends a
comment, or clears the last thing in Needs you. Off until they turn it on. The idea comes from
Sunflower (closed source): ideas only, the sounds are made here in code.

## Requirements

- **R1** Finishing a task plays the task sound once the server says it is done, wherever it is
  finished from (Tasks, Today's tiles, task query blocks in docs). A failed completion plays
  nothing. Ticking a `- [ ]` checkbox while editing a doc is editing text, not finishing a task,
  and plays nothing. Test: `api/winSounds.test.ts`, `components/useWinSounds.test.tsx`.
- **R2** Sending a comment plays the comment sound once it is saved. Editing one plays nothing.
  Test: `api/winSounds.test.ts`.
- **R3** In Needs you, Done or Later on the last item (or a Nudge that empties the list) plays the
  bigger "cleared" sound; Done on a due task with items left plays the task sound. Test:
  `api/winSounds.test.ts`.
- **R4** The sounds come in Dictate's styles (Soft, Pop, Click, Chime): the member's Dictate choice,
  or Soft when Dictate's sounds are Off. Test: `lib/winSounds.test.ts`.
- **R5** Settings → Appearance has "Play a calm sound for small wins", off by default, kept per
  browser (`hotsauce:win-sounds`). Test: `lib/winSounds.test.ts`, `AppearanceSettings.test.tsx`.
- **R6** Silent while a meeting records or is paused, while music plays, and when the page is
  hidden. Only the member's own actions sound; nothing a teammate does. Test:
  `lib/winSounds.test.ts` (property). The style is read again after each win, so a change in
  Dictate reaches the next one without a reload.
- **R7** Each sound is under a second, never louder than Dictate's loudest in the same style, and
  "cleared" lasts at least as long as "task". Test: `lib/winSounds.test.ts`.

## How it works

- `lib/winSounds.ts` holds the tone tables (rendered by Dictate's `renderSound`), the choice and
  `win(event)`, which only sends a `hotsauce:win` event on `window`. The API calls (`tasksApi.complete`,
  `commentsApi.add`) and Needs you send it.
- `components/useWinSounds.ts`, mounted in the app shell, listens while the switch is on: it plays
  the sound, fetches the Dictate style once, and wakes the page's audio on each click or key press
  (Safari and the Mac app's web view only start audio inside one; the sound itself comes a moment
  later, after the server answers). It shares the tool-switch tick's audio context
  (`lib/switchFx.ts` `playSamples`).

## Decisions

- No macOS Focus / Do Not Disturb check: macOS only reports Focus through `INFocusStatusCenter`,
  which needs the restricted communication-notifications entitlement and could stop the signed Mac
  app from launching. The sounds follow the member's own clicks and stay silent while recording,
  so Morgan chose to skip it.
- Per device, not per member, like the tool-switch tick beside it.
