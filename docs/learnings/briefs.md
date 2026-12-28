# Briefs: the agent brief, Briefcast and the Daily Edition

## Pausing briefs nobody reads (2026-12-28)

- **"Opened" needs a deliberate signal, not any request.** The Today tile fetches the same Briefcast
  overview as the Briefcast page, so counting every `GET /api/briefcast` as use would have kept
  every briefing alive forever. The page now sends `opened=1`; the tile doesn't. Playing an episode
  (in the app or from a podcast app) and an AI tool calling `get_agent_brief` also count.
- **Members enrolled before a new field existed have no history.** Treat "no record" as "start
  counting now" (stamp `since` on the first nightly pass) rather than "unused forever", or an
  upgrade would silence everyone's brief the same night.
- **Integration tests for the nightly passes:** dev sign-in users are `dev:<email>` (that is also
  the key in `members.json`), and Briefcast needs `services.spaces.ensureTeamSpace()` first or the
  run fails with "Space team has no clone".
