# Plan: Polish Dictate (spacing, AirPods, silent dictations, links and mouse button, word imports)

## Status

- Shipped. Slice 1 (smart spacing) in 0.78.2 (#267); slices 2 to 5 (AirPods first words, silent
  dictations and the lid warning, links and the mouse button, word list imports) in 0.81.0 (#268),
  Mac app build 188.
- Waiting on a real-Mac check by the owner (AirPods pre-roll, lid warning, side button, links).

## Why

Ideas taken from Superwhisper's changelog, 3.5.0 to 3.6.1 (research page for Morgan, 2026-12-09).
Superwhisper is closed source: these are our own designs, nothing is copied. Morgan picked ideas 1,
2, 6, 7 and 9 for this plan ("yes. also do 6, 7, 8, 9"; idea 8, a better offline model, has its own
plan and owns `OnDeviceSpeech`).

## Decisions

Proposed to Morgan 2026-12-09 with a recommendation each; he accepted all five the same day ("yes"):

1. Keep the mic ready only when it is Bluetooth, for 3 minutes after each dictation, with half a
   second kept from before the key press; the start sound plays once sound really arrives. A
   switch on Settings → This Mac, originally on by default. As of December 15, it defaults off to avoid keeping headphones in call mode.
2. A recording that heard nothing is not sent; it says "Didn't hear anything" and never enters the
   history or the numbers.
3. Mouse side button: off until picked (Back or Forward) in Settings → This Mac; that button then
   acts as the dictation key and no longer goes Back or Forward.
4. Links: `hotsauce://dictate/start`, `/stop`, `/toggle`, `/cancel`, acting like the key hands-free.
5. Import on both word lists: CSV, TSV, TXT, JSON (Aqua Voice exports, Wispr Flow's CSV layout),
   with a preview before anything is added; "said → written" rows become "also heard as".

## Requirements

Smart spacing and capitals (slice 1)
- R1. Just before a paste, the Mac reads up to 200 characters before the cursor and 80 after it in
  the focused field (Accessibility). It never reads a password field. When it can't read, the
  text goes in as heard.
- R2. A space goes before the text after a word, and none after a space, a new line, an opening
  bracket or quote, or before punctuation. A space goes after it when a word follows the cursor.
  No spaces next to Chinese, Japanese or Korean text.
- R3. In the middle of a sentence (not after . ! ? …, a new line, a bullet or an opening quote) the
  first word starts lower case, and a closing full stop is dropped when the sentence carries on
  past the cursor. "?", "!" and "..." stay.
- R4. "I", acronyms (also dotted, "U.S."), mixed-case names, days and months, and every word or
  phrase on the member's and the team's word lists keep their capitals (Mac and web). Other names
  go lower case mid-sentence: add them to a word list.
- R5. Pasting from the history puts the text in as it was kept.
- R6. The Mac (`SmartSpacing`) and the web (`fitDictation`) pass the same cases
  (`apps/dictate-mac/Tests/fixtures/smart-spacing.json`).
- R7. The web check-in box puts dictated words at its cursor (or over its selection), fitted.

No lost first words (slice 2)
- R8. When enabled with a Bluetooth input, the mic stays open for 3 minutes after a dictation ends; a key press
  in that time starts with the last half second already recorded.
- R9. The start sound and "listening" pill wait until the first real audio arrives (at most 1.5 s).
- R10. Settings → This Mac → "Keep the mic ready for Bluetooth headsets" enables R8 and defaults off.

Silent dictations and the lid (slice 3)
- R11. A recording whose level never rose above the silence line is not sent; the pill says
  "Didn't hear anything".
- R12. Silent dictations (no words) are left out of "On this Mac", its search and its numbers.
- R13. With a MacBook's lid closed and the built-in mic picked (or the default), the pill warns
  "Lid closed: the built-in mic can't hear you".

Links and a mouse button (slice 4)
- R14. `hotsauce://dictate/start`, `/stop`, `/toggle` and `/cancel` start a hands-free dictation,
  finish it, do whichever fits, or cancel it.
- R15. Settings → This Mac → "Dictate with a mouse button": Off (default), Back side button or
  Forward side button. The picked button acts as the dictation key (hold to talk, double-click
  for hands-free) and is swallowed.

Word list imports (slice 5)
- R16. My words and Team words each have Import…, taking .csv, .tsv, .txt and .json.
- R17. One column is a word; two columns are "heard, written"; a header row is skipped; lines
  starting with # are comments. JSON: a list of words, a list of `{from, to}` (or `heard`/`written`,
  `word`/`term`), or an object holding such a list.
- R18. A preview names the new words, those already there and the "also heard as" spellings
  before anything is saved; nothing is removed.

## Slices

1. Smart spacing (Mac + web check-in box).
2. Mic kept ready and pre-roll (Mac).
3. Silent dictations and the lid warning (Mac).
4. Links and mouse button (Mac).
5. Word list imports (web; the Mac reads the same lists).
