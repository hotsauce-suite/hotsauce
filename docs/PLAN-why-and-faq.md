# Plan: Why Hotsauce and "Does it do X?"

**Status (2026-12-12):** built in one slice; draft words shown to Morgan before merge. Site only,
plus two Help menu items in the Mac app. Nobody announces it: the owner shares it himself.

Idea 9 from the Sunflower review: a short manifesto page and an honest answer to "Does it do X?",
with a list of what Hotsauce deliberately won't do. Sunflower is closed source: the idea only.

## Requirements

- R1. hotsauce.work/why is a page in the site's style with its title, description, canonical link,
  one h1 and the site header. [site/help.test.js "Why Hotsauce"]
- R2. It stays short: 5 to 10 principles, then "What it asks of you" (the honest costs). [same]
- R3. The FAQ has a "Does it do X?" section (`#does-it-do`), at least 10 questions, each answer
  opening with a verdict: Yes, Partly, Not yet, No, or No, on purpose. Every answer is checked
  against docs/STATUS.md and the code before it goes in. [site/help.test.js "FAQ"]
- R4. The FAQ has "What Hotsauce deliberately won't do" (`#deliberately-not`), at least 5 items,
  linking to /why. [same]
- R5. /why is linked from the header and footer of every help page and the FAQ, and from the
  landing page's footer and FAQ buttons (with "Does it do X?"); llms.txt lists both. [same]
- R6. The Mac app's Help menu has Why Hotsauce and Hotsauce FAQ, opening those pages in the
  browser. [AppMenuLayoutTests]
- R7. Every new FAQ question is in the FAQ's search-engine data. [site/help.test.js "FAQ"]

## Keeping it true

When an app gains or drops something a "Does it do X?" answer covers (calendar, chat, SSO, Windows,
search by meaning, imports), change the answer in the same pull request.
