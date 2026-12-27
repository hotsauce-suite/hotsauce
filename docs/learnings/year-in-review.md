# Learnings: Year in review

- Most meeting notes live in members' personal spaces, not the team space. A "team" number built
  from the team space alone is nearly empty; the team recap has to add up every clone, which is
  why it reads frontmatter counts only and never a note body or transcript.
- "Me" in a transcript is the note-taker only in that person's own space; in a shared note it is
  whoever recorded it. Anything that quotes a member must read `Me` lines from their own space.
- Nothing kept per-member word counts for Dictate (only a log line). Counting starts the day the
  tally table ships, so a first-year number is partial; say so rather than estimate.
- The Mac's direct-to-Deepgram path sends an early cleanup on almost every final result, and each
  one was counted as a dictation with its own words: one 20-final dictation could count 20 times
  and its words grow with the square of its length. Tallies before the `dictation_id` fix (Dec
  2026) are inflated for Mac members who dictate long; nothing can tell them apart afterwards.
- Ask the model for a number from a list you gave it, not for the text: checking the number is
  trivial and the quote can never be invented or altered.
- `modern-screenshot`'s `filter` is the clean way to leave buttons out of a saved card picture:
  mark them `data-no-shot` and filter on the dataset.
- Server unit tests can't import `fast-check` (only `apps/web` has it); a seeded loop over
  generated dates covers the same "never more than given" property without a new dependency.
- Anything that writes AI picks during a GET must not let a model failure fail the page: catch,
  back off for a few minutes, and serve the counts. A refresh should renew the title only, and a
  failed shuffle should leave the saved quote alone; the independent review caught both.
- The same calendar event can have a note in several spaces. When deduping, keep the member's
  own copy, since only its transcript has their lines.
