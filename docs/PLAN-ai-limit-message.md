# Say when the AI spending limit is reached

## Status

- **State:** Shipped (2026-12-29, #536)
- **Owner:** Morgan (product)

## Problem

When the Claude account reached its monthly spending limit, Enhance showed "Request failed (502)". The
server had a reason in its log and dropped it, and the message it did send never arrived: a CDN in
front of the server (Cloudflare, outside its Enterprise plan) replaces the body of an origin's 502 or
504 with its own page. A page that gets such an answer also thinks the server is offline.

## Requirements

- **L1:** A reached spending limit reads "AI spending limit reached", says when it resets, and says an admin can raise it. [server claude-errors.test]
- **L2:** An account with no credit left says so. [server claude-errors.test]
- **L3:** The reset time shows in the member's own time zone, on pages and in streamed answers (Ask, Live assist). An Ask conversation reopened later shows the time in UTC, as saved. [web client.test, streamErrors.test; integration assistant.test]
- **L4:** No error the server writes is a 502 or 504, so its message always reaches the member. [server claude-errors.test, integration meetings.test]
- **L5:** Themes, Forms summaries, Year in review, Live assist, meeting research and People research pass the limit message on instead of "try again". Background help (dictation cleanup, link tags) still falls back silently. [web PrepCard.test; server unit and integration tests]
- **L6:** When something in front of the server answers for it, the page says Hotsauce isn't answering, not a number. [web client.test]
