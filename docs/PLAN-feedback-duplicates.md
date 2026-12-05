# Plan: spot duplicate feedback

Status (2026-12-05): building. Idea borrowed from storytold/autocraft (MIT OR Apache-2.0; ideas
only, no code copied). Decisions: the check is for the team only (the sender sees nothing new); it
compares against open feedback only; it never closes, merges or relabels anything but the new item.

## How it fits together

After Send feedback files an issue, the server asks the feedback model (`FEEDBACK_MODEL`, Haiku by
default) whether the new item reports the same bug or asks for the same thing as any open feedback.
It runs after the member's request has been answered, so sending is no slower. If it finds matches:

- the new issue gets the `possible duplicate` label and one comment naming the earlier issues;
- each earlier issue gets one comment: "Also reported by <name> in #<new>".

Both comments carry `<!-- hotsauce-feedback-duplicate -->`, so the app never shows them to a sender
as the team's question. The daily review (Haven's ops repo, `docs/feedback-routine.md`) confirms or
removes the label and puts real pairs to the owner.

## Requirements

D1. `DuplicateFinder.find` sends the new item and the candidates to the model with no tools, member
    text escaped and marked as data, and returns only issue numbers from the candidates (at most 3).
D2. Anything unexpected from the model (not JSON, unknown numbers, an error) means "no duplicates".
D3. Candidates are open feedback issues other than the new one, newest first, at most 60; with none
    the model is not called.
D4. On a match the new issue gets the `possible duplicate` label and a comment linking each match;
    each match gets an "Also reported by" comment naming the new item's sender. Nothing is closed.
D5. The comments carry the duplicate marker and are never shown as the team's question in "Your
    feedback".
D6. A failure in the check never fails or slows the member's submit.
D7. Comment text is ours: titles and names pass through `plain()`; the model's own words are never
    posted.
