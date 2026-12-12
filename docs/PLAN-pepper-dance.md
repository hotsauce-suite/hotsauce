# Pepper bigger and dancing in the wide bar

## Status
Built 2026-12-12. Web and Mac app (the Mac app shows the web rail).

## Requirements
1. When the left bar is widened, Pepper is drawn noticeably bigger (72 px instead of 32 px); in the narrow bar he keeps his size.
2. Awake in the wide bar, Pepper sways and breaks into a short shimmy and jump every six seconds.
3. Asleep, he keeps breathing instead of dancing; a hop (task or recording done, or a click) still wins over the dance.
4. Reduce motion stops the dance; Settings → Appearance still turns Pepper off.
5. In windows shorter than 48rem the wide-bar pepper steps aside, so the apps keep their room.

Tests: `apps/web/src/rail/Mascot.test.tsx` covers 1, 2 and the asleep part of 3 (via the `data-wide` and `data-mood` attributes). The hop winning over the dance, reduced motion and the 48rem cutoff are CSS (jsdom draws no animations) and were checked by hand in Chromium.
