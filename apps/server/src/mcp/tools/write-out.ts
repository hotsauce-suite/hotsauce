import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AppDeps } from '../../api/env.js'
import type { Principal } from '../../auth/index.js'
import { MAX_CONTEXT, MAX_POINTS, WRITE_OUT_PLACES } from '../../writeout/index.js'
import { runTool } from '../result.js'

export type WriteOutToolDeps = Pick<AppDeps, 'writeOut'>

/** Write it out in my voice (docs/PLAN-write-it-out.md R6). Writes nothing anywhere. */
export function registerWriteOutTools(
  server: McpServer,
  deps: WriteOutToolDeps,
  principal: Principal,
) {
  if (!deps.writeOut.enabled) return
  server.registerTool(
    'write_in_my_voice',
    {
      title: 'Write it out in my voice',
      description:
        "Turns a few points the member jotted down into a full reply written the way they write (from their agent brief's communication style and their own recent comments and check-in answers). It says only what the points say and never adds facts. Nothing is sent or saved: show the member the text, or put it where they asked, for them to read before sending.",
      inputSchema: {
        points: z.string().min(1).max(MAX_POINTS).describe('What to say, in short points'),
        place: z
          .enum(WRITE_OUT_PLACES)
          .optional()
          .describe('Where it goes: comment (default), chat, checkin (a check-in answer) or email'),
        replying_to: z
          .string()
          .max(MAX_CONTEXT)
          .optional()
          .describe('What the reply answers, so it fits: the question or the message'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ points, place, replying_to }) =>
      runTool(() =>
        deps.writeOut.write(principal, { points, place: place ?? 'comment', context: replying_to }),
      ),
  )
}
