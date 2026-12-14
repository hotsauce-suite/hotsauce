# Plan: Dictate starts at once in the web app

The web Dictate button (Check-ins' answer box) took a second or two to answer a press, and the box
showed only its focus border while it listened. In the Mac app the same page runs in WKWebView,
where opening the microphone is slowest.

## Status

Built on `claude/project-thread-45rotc`.

## Requirements

1. **Answered at once.** The press sets the button to Listening… (pressed, stop icon) before the
   microphone opens; the start sound still plays only once it is really recording, so it marks
   when to speak. A second press while it opens cancels and lets the mic go.
   *(Checkins.test.tsx "web start R1")*
2. **The listening glow.** The box the words go into wears the Mac app's edge glow
   (`EdgeGlowLook.line`): a gold-amber line, its soft glow and a warm inner wash, fading in over
   150 ms, pulsing slowly while the words are written up, gone after. Static under Reduce motion.
   *(Checkins.test.tsx "web start R1, R2"; DictateButton.test.ts colour matches the Swift)*
3. **Mic warmed ahead of the press.** Pointing at (or tabbing to) Dictate opens the microphone, and
   the press uses it; unused, it is let go after 8 s. Only where no prompt can appear: in the Mac
   app (which grants its own pages the mic) or a browser where the site already has it.
   *(Checkins.test.tsx "web start R3", both cases)*
4. **Never waits on the server.** The member's send key and sounds are read when the button
   appears; the press no longer waits on them. *(code review)*
