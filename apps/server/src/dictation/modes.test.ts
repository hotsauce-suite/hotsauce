import { describe, expect, it } from 'vitest'
import {
  defaultDictationModes,
  matchDictationMode,
  parseDictationModes,
  sanitizeModes,
} from './modes.js'

describe('matchDictationMode', () => {
  it('matches default Coding, Email, and Chat modes by app name', () => {
    const modes = defaultDictationModes()
    expect(matchDictationMode(modes, { name: 'Cursor' })?.id).toBe('coding')
    expect(matchDictationMode(modes, { name: 'Slack' })?.id).toBe('chat')
    expect(matchDictationMode(modes, { name: 'Mail' })?.id).toBe('email')
    expect(matchDictationMode(modes, { name: 'Gmail' })?.id).toBe('email')
    expect(matchDictationMode(modes, { name: 'Notes' })).toBeNull()
  })

  it('matches by exact bundle ID and whole-word app name, skipping disabled modes', () => {
    const modes = sanitizeModes([
      {
        id: 'off-mode',
        name: 'Disabled',
        baseMode: 'literal',
        instructions: '',
        apps: ['Cursor'],
        enabled: false,
      },
      {
        id: 'custom-code',
        name: 'My Code',
        baseMode: 'clean',
        instructions: 'Keep filenames exact.',
        apps: ['com.todesktop.230313mzl4w4u92', 'Zed'],
        enabled: true,
      },
    ])
    expect(
      matchDictationMode(modes, { name: 'Cursor', bundle: 'com.todesktop.230313mzl4w4u92' })?.id,
    ).toBe('custom-code')
    // Doesn't false-match partial substrings like "blazed"
    expect(matchDictationMode(modes, { name: 'Blazed' })).toBeNull()
  })

  it('round-trips through JSON cleanly and strips invalid entries', () => {
    const sanitized = sanitizeModes([
      {
        id: '  my mode! ',
        name: '  Standup <script> ',
        baseMode: 'voice',
        instructions: 'Short bullet points.',
        apps: ['Slack', 'slack', '  ', 'Linear'],
        enabled: true,
      },
    ])
    expect(sanitized).toHaveLength(1)
    expect(sanitized[0]?.id).toBe('my-mode')
    expect(sanitized[0]?.name).toBe('Standup script')
    expect(sanitized[0]?.apps).toEqual(['Slack', 'Linear'])
    expect(parseDictationModes(JSON.stringify(sanitized))).toEqual(sanitized)
  })
})
