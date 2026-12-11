import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { area, contents, howTo } from '../../ui-guide/index.js'
import { READ_ONLY, runTool } from '../result.js'

/**
 * how_to: the UI guide (docs/PLAN-ui-guide.md). Step-by-step answers to "how do I … in the app?",
 * with the real button, menu and key names, so an AI tool never has to guess at the screens.
 */
export function registerGuideTools(server: McpServer, product: string) {
  const name = product || 'Hotsauce'
  server.registerTool(
    'how_to',
    {
      title: `How to do something in ${name}`,
      description: `Step-by-step instructions for doing something yourself in the ${name} app (web, Mac app, phone, Chrome extension): where an app is, how to make, rename, move, delete, restore, share or export something, keyboard shortcuts, trash, undo and file history. Call it whenever the member asks how to do something in the app, and answer with its steps and its exact button and menu names. Never guess at buttons or menus it doesn't name. Pass area to read one app's whole page.`,
      inputSchema: {
        question: z
          .string()
          .min(1)
          .max(500)
          .optional()
          .describe('What the member wants to do, in their words: "delete a meeting note"'),
        area: z
          .string()
          .max(40)
          .optional()
          .describe(
            'An app or area ("Meetings", "Tasks", "Mac app"). With a question it breaks ties; alone it returns that whole page',
          ),
        platform: z
          .enum(['mac', 'windows', 'any'])
          .optional()
          .describe('The member’s computer, for keyboard shortcuts (⌘ or Ctrl). Default: any'),
      },
      annotations: READ_ONLY,
    },
    ({ question, area: where, platform }) =>
      runTool(async () => {
        const p = platform === 'mac' ? 'mac' : platform === 'windows' ? 'other' : 'both'
        if (!question) {
          const page = where ? area(where, p) : null
          return page ?? { areas: contents() }
        }
        const matches = howTo(question, { ...(where ? { area: where } : {}), platform: p })
        if (matches.length === 0) {
          return {
            matches: [],
            note: 'Nothing in the guide matches. Say so rather than guess, and offer the areas below.',
            areas: contents(),
          }
        }
        return { matches }
      }),
  )
}
