import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import manifest from './proof.wasm.json'
import { checkProof, suggestProof } from './proofWasm'

describe('proof.wasm', () => {
  it('matches the checked-in manifest checksum and byte length', async () => {
    const file =
      [
        resolve(process.cwd(), 'src/lib/proof/proof.wasm'),
        resolve(process.cwd(), 'apps/web/src/lib/proof/proof.wasm'),
      ].find((p) => existsSync(p)) ?? resolve(process.cwd(), 'src/lib/proof/proof.wasm')
    const bytes = await readFile(file)
    expect(bytes.byteLength).toBe(manifest.bytes)
    const sha = createHash('sha256').update(bytes).digest('hex')
    expect(sha).toBe(manifest.sha256)
  })

  it('checks spelling, dialects (en-US vs en-GB), grammar, and custom word lists offline', async () => {
    const usIssues = await checkProof({
      lang: 'en-US',
      grammar: true,
      userWords: ['Hotsauce', 'Morgan Holland'],
      ignoreWords: ['blargle'],
      segments: [
        {
          text: 'Hotsauce and Morgan wrote a apple documnt about colour and blargle.',
          offset: 20,
          listItem: false,
        },
      ],
    })

    expect(usIssues.some((i) => i.kind === 'spelling' && i.word === 'documnt')).toBe(true)
    expect(usIssues.some((i) => i.kind === 'spelling' && i.word === 'colour')).toBe(true)
    expect(usIssues.some((i) => i.kind === 'grammar' && i.word === 'a')).toBe(true)
    expect(usIssues.some((i) => i.word === 'Hotsauce')).toBe(false)
    expect(usIssues.some((i) => i.word === 'Morgan')).toBe(false)
    expect(usIssues.some((i) => i.word === 'blargle')).toBe(false)

    const suggestions = await suggestProof('documnt', 'en-US', 5)
    expect(suggestions).toContain('document')

    const gbIssues = await checkProof({
      lang: 'en-GB',
      grammar: false,
      segments: [{ text: 'The colour and organisation look great.', offset: 0 }],
    })
    expect(gbIssues).toEqual([])
  })
})
