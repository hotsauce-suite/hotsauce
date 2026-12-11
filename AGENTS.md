# Notes for coding agents

Start with [docs/START-HERE.md](docs/START-HERE.md): what Hotsauce is, how the code fits together,
how to run and test it, the decisions already made and why, and where the product ideas came from.

Then read `docs/STATUS.md` (what exists today), the section of `docs/ARCHITECTURE.md` for the area
you're touching, its `docs/PLAN-<topic>.md` and `docs/learnings/<area>.md`, and `CONTRIBUTING.md`
for the rules. `CLAUDE.md` holds the same working rules for Claude Code.

Run every gate before you finish: `pnpm lint`, `pnpm typecheck`, `pnpm exec tsc -p e2e`,
`pnpm test`, `pnpm build && pnpm test:e2e`.
