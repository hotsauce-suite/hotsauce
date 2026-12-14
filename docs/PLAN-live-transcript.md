# Plan: Live transcript view in Meetings

## Status

2026-12-11: built (web + Mac app) on the recommended answers, review fixes in (focus, split-final order, phone width, help pages). PR #288.

## What it is

While a meeting records, a Notes | Transcript switch sits under the meeting's title bar.
Transcript swaps the notepad for the live transcript, grouped by speaker, with a timestamp per
group and dots on the words still coming in. It replaces the old side panel. The one-line
"latest thing said" strip stays at the foot of Notes; clicking it opens Transcript. Copy and Find
sit on the right of the switch. The Mac app shows the same page, so it gets the same view, plus
View → Show Transcript.

## Decisions (Morgan's answers, recommended set)

- **Layout**: the switch replaces the side panel (one way to see the transcript). Notes stays the
  default view. The notepad keeps its text and cursor while hidden (it stays mounted).
- **Labels**: the member's own track reads "<their name>'s mic" ("Your mic" without a name).
  The call's side keeps the supplied speaker label (usually "Speaker 1", "Speaker 2"…) and shows
  "Call audio" if no speaker was identified. Names added in the saved note aren't known live.
- **Groups**: short consecutive lines from the same speaker share a row; long runs start another
  timestamped row rather than becoming a wall of text. Like the saved transcript pane, the label
  and time sit beside the words (above them on narrow screens). A partial (words still arriving)
  shows faint, with animated dots.
- **Copy** copies the transcript so far as plain text, one "label (m:ss): text" line per group.
- **Find** filters to groups containing the words and highlights them; Esc in the Find box closes it.
- **Focus** follows the view: Notes puts the cursor back in the notepad, Transcript focuses the transcript.
- **Order**: a final Deepgram splits by speaker keeps its later runs right after its first (`applySegment`).
- **Phones**: the switch shows icons only below `sm`. Ctrl+Alt+T is taken by some Linux desktops; Mac first.
- **Shortcut** ⌥⌘T flips Notes and Transcript (⇧⌘T is the browser's reopen-tab).
- **Saved notes** keep the transcript panel beside the note (not this thread).
- **Mac app**: View → Show Transcript (⌥⌘T) while a meeting records, through
  `window.hotsauceLiveTranscript.toggle()` offered by the live page.

## Requirements

1. R1 `groupSegments` merges short consecutive same-speaker segments in order, breaks up long
   runs, and shows a partial as the live tail. (unit, fast-check)
2. R2 `speakerLabel`: the mic has its own label; the call keeps supplied speaker labels and uses
   "Call audio" for the unnamed track. (unit)
3. R3 The live page shows a Notes | Transcript switch; Transcript shows groups with labels and
   times; Notes shows the notepad again with its text intact. (component)
4. R4 The strip's latest line opens Transcript when clicked. (component)
5. R5 New words follow at the bottom only while the reader is at the bottom. (component)
6. R6 Copy puts the plain-text transcript on the clipboard and says so. (component)
7. R7 Find filters groups and highlights matches; no match says so. (component)
8. R8 ⌥⌘T flips the view; it is in the shortcut catalog and the `?` sheet. (component + catalog)
9. R9 The page offers `window.hotsauceLiveTranscript` while recording, and removes it on leave;
   the Mac app's View menu item calls it. (component + Swift unit for the menu layout)
10. R10 Critical journey in a real browser: start a meeting with the fake transcriber, switch to
    Transcript, see lines stream under a label. (Playwright)

## Support materials

Live demo mocks (if they show a live meeting), help page for Meetings, landing Meetings window
feature list, keyboard sheet (automatic), Mac app View menu.
