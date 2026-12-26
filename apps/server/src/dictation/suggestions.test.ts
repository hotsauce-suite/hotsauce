import { describe, expect, it } from 'vitest'
import { HotsauceError } from '../errors.js'
import {
  DISMISSED_SUGGESTIONS_PATH,
  dismissWordSuggestion,
  extractWordSuggestions,
  readDismissedSuggestions,
} from './suggestions'

describe('extractWordSuggestions', () => {
  it('extracts attendee names, companies, and acronyms while filtering stop words and existing/dismissed entries', () => {
    const suggestions = extractWordSuggestions({
      events: [
        {
          title: 'Weekly Sync with HavenReady & HIPAA Review',
          attendees: [
            { name: 'Rajiv Sharma', email: 'rajiv@havenready.com' },
            { name: 'Priya Nair', email: 'priya@acme.io' },
          ],
        },
      ],
      meetings: [
        {
          title: 'Q4 SOC2 Kickoff',
          attendees: ['Rajiv Sharma <rajiv@havenready.com>'],
          companies: ['HavenReady', 'Stripe'],
        },
      ],
      existing: ['Stripe'],
      dismissed: ['Priya Nair'],
    })

    expect(suggestions).toContain('Rajiv Sharma')
    expect(suggestions).toContain('HavenReady')
    expect(suggestions).toContain('HIPAA')
    expect(suggestions).toContain('SOC2')
    expect(suggestions).not.toContain('Stripe')
    expect(suggestions).not.toContain('Priya Nair')
    expect(suggestions).not.toContain('Weekly')
    expect(suggestions).not.toContain('Sync')
    expect(suggestions).not.toContain('Q4')
  })

  it('persists dismissed suggestions in personal Git space', async () => {
    const files = new Map<string, string>()
    const deps = {
      git: {
        readFile: async (_space: string, path: string) => {
          const content = files.get(path)
          if (content === undefined) throw new HotsauceError('not_found', 'missing')
          return { content, blobOid: 'b', headOid: 'h' }
        },
        commit: async (
          _space: string,
          req: { changes: Array<{ path: string; content: string | Uint8Array | null }> },
        ) => {
          for (const f of req.changes) {
            if (typeof f.content === 'string') files.set(f.path, f.content)
          }
          return { status: 'committed' as const, oid: 'c1', blobOid: 'b1' }
        },
      },
      spaces: {
        visibleSpaces: async () => [
          { name: 'personal-morgan', kind: 'personal' as const, label: 'Personal' },
        ],
      },
    }
    const principal = {
      userId: 'u1',
      email: 'morgan@example.test',
      name: 'Morgan',
      handle: 'morgan',
      isAdmin: true,
    }
    const author = { name: 'Morgan', email: 'morgan@example.test' }

    expect(await readDismissedSuggestions(deps, principal)).toEqual([])
    await dismissWordSuggestion(deps, principal, author, 'AcmeCorp')
    expect(files.has(DISMISSED_SUGGESTIONS_PATH)).toBe(true)
    expect(await readDismissedSuggestions(deps, principal)).toEqual(['AcmeCorp'])
  })

  it('never wipes the dismissed list when reading it fails during a dismiss', async () => {
    let content = '["Acme"]\n'
    let failRead = false
    const deps = {
      git: {
        readFile: async () => {
          if (failRead) throw new Error('git is busy')
          return { content, blobOid: 'b', headOid: 'h' }
        },
        commit: async (
          _space: string,
          req: { changes: Array<{ path: string; content: string | Uint8Array | null }> },
        ) => {
          const next = req.changes[0]?.content
          if (typeof next === 'string') content = next
          return { status: 'committed' as const, oid: 'c1', blobOid: 'b1' }
        },
      },
      spaces: {
        visibleSpaces: async () => [{ name: 'p', kind: 'personal' as const, label: 'Personal' }],
      },
    }
    const principal = { userId: 'u1', email: 'a@x.test', name: 'A', handle: 'a', isAdmin: false }
    failRead = true
    await expect(
      dismissWordSuggestion(deps, principal, { name: 'A', email: 'a@x.test' }, 'Globex'),
    ).rejects.toThrow('git is busy')
    failRead = false
    expect(await readDismissedSuggestions(deps, principal)).toEqual(['Acme'])
  })
})
