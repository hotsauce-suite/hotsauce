# Plan: Dictate starts at once in the web app

The web Dictate button (Check-ins' answer box) took a second or two to answer a press, and the box
showed only its focus border while it listened. In the Mac app the same page runs in WKWebView,
where opening the microphone is slowest.

## Status

Built on `claude/project-thread-45rotc`.

## Requirements

1. **Answered at once.** The press sets the button to "Opening the mic…" (pressed, stop icon) and
   a dimmer glow on the box before the microphone opens. The full glow, "Stop and add the words"
   and the start sound come only once it is really recording, so they mean "speak now". A second
   press while it opens cancels and lets that mic go, however many presses follow; the send key
   does nothing while it opens.
   *(Checkins.test.tsx "web start R1")*
2. **The listening glow.** The box the words go into wears the Mac app's edge glow
   (`EdgeGlowLook.line`): a gold-amber line, its soft glow and a warm inner wash, fading in over
   150 ms, pulsing slowly while the words are written up, gone after. Static under Reduce motion.
   *(Checkins.test.tsx "web start R1, R2"; DictateButton.test.ts colour matches the Swift)*
3. **Mic warmed ahead of the press, in the Mac app only.** There opening the mic is slow and the
   app grants its own pages the mic, so no prompt can appear. Pointing at (or tabbing to) Dictate
   opens it and the press uses it; leaving the button lets it go 1.5 s later, and hiding the page
   at once. Never on touch. Browsers open it on the press (fast there) and never light their mic
   for a passing pointer. *(Checkins.test.tsx "web start R3", both cases)*
4. **Never waits on the server.** The member's send key and sounds are read when the button
   appears; the press no longer waits on them. *(code review)*
