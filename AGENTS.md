# Notes for coding agents

Start with [docs/START-HERE.md](docs/START-HERE.md): what Hotsauce is, how the code fits together,
how to run and test it, the decisions already made and why, and where the product ideas came from.

Then read `docs/STATUS.md` (what exists today), the section of `docs/ARCHITECTURE.md` for the area
you're touching, its `docs/PLAN-<topic>.md` and `docs/learnings/<area>.md`, and `CONTRIBUTING.md`
for the rules. `CLAUDE.md` holds the same working rules for Claude Code.

Run every gate before you finish: `pnpm lint`, `pnpm typecheck`, `pnpm exec tsc -p e2e`,
`pnpm test`, `pnpm build && pnpm test:e2e`.

## Write summaries in smart layman's terms (Morgan's standing rule, 2026-12-16)

Morgan is the product owner, not an engineer. Never end a thread or update with a wall of function
names, file paths, or test runner jargon unless explicitly asked. Write every wrap-up in clear,
smart, plain English covering:

- **What problem we were solving**: what was broken or confusing from a user's point of view.
- **The solution**: the product logic or approach in plain terms.
- **What changed**: what behaves differently in the app now (with the release number / PR link).
- **What we learned along the way**: surprises, side fixes, or edge cases worth knowing.
- **How to get the update & test it**: whether it updates automatically or needs a click (for
  example, Settings → Data and updates, Mac app update, or a browser refresh) and concrete steps to
  verify it on real data.

