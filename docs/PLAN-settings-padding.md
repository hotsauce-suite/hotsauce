# Plan: every setting sits in a padded card

**Status:** (Dec 9, 2026) Round 1 (Settings) shipped in #270. Round 2 (lists across the apps) is
built and in its own PR. Morgan said yes to both questions on Dec 9.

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

## Round 2: lists across the apps

A pass over Today, Docs, Meetings, Tasks, Notes, Links, Clips, Dictate, Boards, Tables, Forms,
Check-ins and Files (empty and with the demo's sample data) found one kind of problem: lists of
rows. Tasks and Meetings drew their rows in a card. Forms, Check-ins, Links, Files, Tables, Pages,
People and Sign drew them straight on the page, and the carded ones each used their own shade.
Today's cards, the Notes and Boards grids, and Dictate's sections were already fine.

6. **One list card.** `components/ListCard.tsx` holds `ListCard`, `listCardClass`, `listRowPad`
   (`px-4 py-3`) and `listLinkRowClass`. Every list above and the carded lists in Tasks, Meetings,
   Action items, Voice notes, Dictate and Briefcast use it.
7. **Rows padded.** Each row in a list card has the row padding. Test:
   `components/listCards.test.tsx` (Links, Files, Check-ins, People, and Tasks' sides).
8. **Nothing clipped, nothing empty.** The card has no `overflow-hidden`, so a dragged task and the
   keyboard focus ring stay whole. An empty list draws no box (`empty:hidden`).
