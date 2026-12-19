import { describe, expect, it } from 'vitest'
import {
  DeckFrontmatter,
  deckIdOf,
  deckPath,
  isDeckId,
  isDeckLinkExpired,
  latestDeckVersion,
  newId,
} from './index.js'

const SHA = 'a'.repeat(64)

function sampleDeck() {
  const id = newId()
  const fileId = newId()
  const linkId = newId()
  return {
    id,
    type: 'deck' as const,
    title: 'Series A Pitch Deck',
    created: '2026-12-18T10:00:00.000Z',
    created_by: 'morgan@acme.example',
    updated: '2026-12-18T10:00:00.000Z',
    versions: [
      {
        version: 1,
        file: fileId,
        space: 'morgan',
        name: 'Series A Pitch Deck.pdf',
        sha256: SHA,
        size: 123456,
        pages: [
          { width: 960, height: 540 },
          { width: 960, height: 540 },
        ],
        created: '2026-12-18T10:00:00.000Z',
        created_by: 'morgan@acme.example',
      },
    ],
    links: [
      {
        id: linkId,
        name: 'Sequoia Capital',
        token: 'AbCdEfGhIjKlMnOpQrStUv',
        active: true,
        require_email: true,
        passcode_hash: null,
        expires_at: '2027-01-17T10:00:00.000Z',
        allow_download: false,
        created: '2026-12-18T10:00:00.000Z',
        created_by: 'morgan@acme.example',
      },
    ],
  }
}

describe('Send deck format (packages/format/src/send.ts)', () => {
  it('builds and parses deck paths and ids', () => {
    const id = newId()
    expect(isDeckId(id)).toBe(true)
    expect(isDeckId('not-a-ulid')).toBe(false)
    expect(deckPath(id)).toBe(`send/${id}.md`)
    expect(deckIdOf(`send/${id}.md`)).toBe(id)
    expect(deckIdOf('docs/hello.md')).toBeNull()
    expect(deckIdOf(`send/${id}.txt`)).toBeNull()
  })

  it('validates DeckFrontmatter and keeps unknown keys for rollback safety', () => {
    const raw = { ...sampleDeck(), future_flag: 'keep-me' }
    const parsed = DeckFrontmatter.parse(raw)
    expect(parsed.title).toBe('Series A Pitch Deck')
    expect((parsed as Record<string, unknown>).future_flag).toBe('keep-me')
    expect(latestDeckVersion(parsed).version).toBe(1)
  })

  it('picks the highest version from latestDeckVersion', () => {
    const deck = sampleDeck()
    deck.versions.push({
      ...deck.versions[0]!,
      version: 2,
      name: 'Series A Pitch Deck v2.pdf',
    })
    expect(latestDeckVersion(deck).version).toBe(2)
    expect(latestDeckVersion(deck).name).toBe('Series A Pitch Deck v2.pdf')
  })

  it('checks link expiration accurately', () => {
    const now = new Date('2026-12-20T00:00:00.000Z')
    expect(isDeckLinkExpired({ expires_at: null }, now)).toBe(false)
    expect(isDeckLinkExpired({ expires_at: '2026-12-21T00:00:00.000Z' }, now)).toBe(false)
    expect(isDeckLinkExpired({ expires_at: '2026-12-20T00:00:00.000Z' }, now)).toBe(true)
    expect(isDeckLinkExpired({ expires_at: '2026-12-19T23:59:59.000Z' }, now)).toBe(true)
  })
})
