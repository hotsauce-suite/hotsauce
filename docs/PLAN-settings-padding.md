# Plan: every setting sits in a padded card

**Status:** (Dec 9, 2026) Round 1 (Settings) is built. It covers This Mac, General, Appearance,
Connections and every organization page. Round 2 (the rest of the app) comes next, in its own PR.
Morgan said yes to both questions on Dec 9.

Morgan, Dec 9: "go through the app starting in Settings and fix padding". Settings → This Mac
showed Send key and Sounds flush against the Dictation card's edge, with no padding and no divider,
under rows that had both. A pass over every Settings page found the same kind of problem
elsewhere. Some controls sat straight on the page with no card (Keyboard, Weather, the theme
picker, Today's sky, token forms, every organization form). Others sat under a card instead of
in it (the Breaks choices, Send test notification).

## Decisions (Morgan, Dec 9)

- Q1: every setting sits inside a card with the same row padding and dividers as the top of This
  Mac. The card and row are built once and shared. No wording or order changes.
- Q2: Settings ships first. The rest of the app is round 2, shown to Morgan as before and after
  pictures.

## Round 1 requirements

1. **One card.** `components/SettingsCard.tsx` holds `SettingsCard`, `SettingsRow` (label left,
   control right), `SettingsBlock` (anything taller) and the class strings for code that can't
   use the components. Rows are `p-4` and split by a line.
   A card that follows a section's intro paragraph has 1rem above it. A section that already
   spaces its parts uses `flush`.
2. **Nothing loose.** On General, Appearance, Connections, This Mac and every organization page,
   every input, select and textarea sits inside a card (`data-settings-card`). Test:
   `routes/settings/settingsCards.test.tsx` (loose).
3. **Nothing flush.** Every control inside a card has row padding between it and the card's edge.
   Test: same file (unpadded). It fails on the old This Mac Send key and Sounds.
4. **One title size.** Today's sky uses the same section title as every other section.
5. **The Mac app gets it for free.** This Mac is the web page inside the Mac app's window, so the
   Mac app picks the change up when Haven updates. No Mac build is needed.

AI's two numbered key cards and Data's repository choices stay cards of their own
(`SectionForm framed={false}`), so neither page nests a card in a card. Connections → Calendars is
a card of rows too.

## Round 2 (next)

Go through Today, Docs, Meetings, Tasks, Notes, Links, Clips, Dictate, Boards, Tables, Forms,
Check-ins and Files for the same kind of problem, in the same way. Show Morgan before and after
pictures.
