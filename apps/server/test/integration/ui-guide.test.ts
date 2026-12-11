// The UI guide as Ask and connected AI tools reach it (docs/PLAN-ui-guide.md G11, G14).

import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'
import { createServices, type Services } from '../../src/services.js'
import { TEAM_SPACE } from '../../src/spaces/index.js'
import { TEAM_COPY_PATH } from '../../src/ui-guide/index.js'
import { writeTeamCopy } from '../../src/ui-guide/teamCopy.js'
import { makeTempDir, removeDir } from '../helpers/git.js'

const ALICE = 'alice@example.test'
const HOTSAUCE = { name: 'Hotsauce', email: 'hotsauce@example.test' }

let root: string
let services: Services
let app: ReturnType<typeof createApp>

beforeEach(async () => {
  root = await makeTempDir('hotsauce-ui-guide-')
  const config = loadConfig({
    NODE_ENV: 'test',
    AUTH_MODE: 'dev',
    HOST_KIND: 'local',
    DATA_DIR: join(root, 'data'),
    LOCAL_HOST_DIR: join(root, 'remotes'),
    ALLOWED_EMAIL_DOMAINS: 'example.test',
    WEBHOOK_SECRET: 'test-webhook-secret',
  })
  services = createServices(config)
  await services.spaces.ensureTeamSpace()
  app = createApp(services)
})

afterEach(async () => {
  await services.tokens.idle()
  services.index.close()
  await removeDir(root)
})

async function connect(): Promise<Client> {
  const res = await app.request('/api/tokens', {
    method: 'POST',
    headers: { 'x-hearth-dev-user': ALICE, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Claude Code' }),
  })
  const { token } = (await res.json()) as { token: string }
  const transport = new StreamableHTTPClientTransport(new URL('http://hotsauce.test/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => app.request(new Request(input, init)),
  })
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

async function howTo(client: Client, args: Record<string, unknown>) {
  const result = (await client.callTool({ name: 'how_to', arguments: args })) as CallToolResult
  const first = result.content[0]
  return JSON.parse(first?.type === 'text' ? first.text : 'null')
}

describe('how_to over MCP (G11)', () => {
  it('answers with the steps, the real button names and the keys for the platform', async () => {
    const client = await connect()
    const del = await howTo(client, { question: 'how do I delete a task', platform: 'mac' })
    expect(del.matches[0]).toMatchObject({ area: 'Tasks', heading: 'Delete a task' })
    expect(del.matches[0].steps).toContain('**Delete task**')
    expect(del.matches[0].steps).not.toContain('{key:')

    const trash = await howTo(client, { question: 'where did my deleted note go?' })
    expect(trash.matches.map((m: { heading: string }) => m.heading)).toContain(
      'Restore a deleted note',
    )

    const key = await howTo(client, { question: 'shortcut for due tomorrow', platform: 'windows' })
    expect(key.matches[0]).toMatchObject({ area: 'Tasks', heading: 'Set a due date' })
    expect(key.matches[0].steps).toContain('m for tomorrow')

    const page = await howTo(client, { area: 'Mac app' })
    expect(page).toContain('Move to Folder…')

    const nothing = await howTo(client, { question: 'zzz qqq' })
    expect(nothing.matches).toEqual([])
    expect(nothing.areas).toContain('Meetings')
    await client.close()
  })
})

describe('the team-space copy (G14)', () => {
  const deps = () => ({
    git: services.git,
    syncer: services.syncer,
    committer: HOTSAUCE,
    product: 'Hotsauce',
    team: TEAM_SPACE,
  })

  it('writes docs/hotsauce-ui-guide.md once, then leaves it until the guide changes', async () => {
    expect(await writeTeamCopy(deps())).toBe('written')
    const first = await services.git.readFile(TEAM_SPACE, TEAM_COPY_PATH)
    expect(first.content).toMatch(/^# How to use Hotsauce\n/)
    expect(first.content).toContain('## Meetings')
    expect(first.content).toContain('⌘J (Ctrl+J on Windows)')
    expect(await writeTeamCopy(deps())).toBe('unchanged')

    expect(first.content).toMatch(/<!-- hotsauce-ui-guide [0-9a-f]{16} -->\n$/)

    // A member's edit stays until a release brings a different guide…
    const edited = first.content.replace('# How to use Hotsauce', '# How to use Hotsauce (ours)')
    await services.git.commit(TEAM_SPACE, {
      changes: [{ path: TEAM_COPY_PATH, content: edited }],
      author: { name: 'Alice', email: ALICE },
      message: 'edit',
    })
    expect(await writeTeamCopy(deps())).toBe('unchanged')
    // …and a copy that lost its mark (or holds another guide) is replaced.
    await services.git.commit(TEAM_SPACE, {
      changes: [{ path: TEAM_COPY_PATH, content: '# Mine now\n' }],
      author: { name: 'Alice', email: ALICE },
      message: 'edit',
    })
    expect(await writeTeamCopy(deps())).toBe('written')
    const back = await services.git.readFile(TEAM_SPACE, TEAM_COPY_PATH)
    expect(back.content).toBe(first.content)
  })
})
