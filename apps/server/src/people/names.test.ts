import { expect, it } from 'vitest'
import { bestLabel, suggestName } from './names.js'

it('prefers full labels and skips email placeholders', () => {
  expect(bestLabel('ada@acme.io', 'Ada', 'Ada Lovelace')).toBe('Ada Lovelace')
  expect(bestLabel(' ', null, '李 明')).toBe('李 明')
})
it('formats likely names without guessing where a concatenated name splits', () => {
  expect(suggestName('josé_garcía42+events@acme.io')).toBe('José García')
  expect(suggestName('ada-lovelace@acme.io')).toBe('Ada Lovelace')
  expect(suggestName('ada@acme.io')).toBe('Ada')
  expect(suggestName('j.smith@acme.io')).toBe('J Smith')
})
it('keeps shared mailboxes and opaque IDs as addresses', () => {
  for (const local of [
    'support',
    'no-reply',
    'info+case',
    'team.billing',
    '12345',
    'u29g6',
    'a.b',
    'admin',
  ])
    expect(suggestName(local + '@acme.io')).toBeUndefined()
})
