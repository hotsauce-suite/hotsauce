import { describe, expect, it } from 'vitest'
import { manifestFor } from './webManifest'

// docs/PLAN-app-icon.md I5

const built = {
  name: 'Hotsauce',
  icons: [
    { src: '/icon-192.png', sizes: '192x192' },
    { src: '/icon-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
  ],
  shortcuts: [{ name: 'Docs', icons: [{ src: '/icon-192.png' }] }],
}
const looks = new Set(['dark', 'winter'])

describe('install manifest', () => {
  it('names the app after the organization', () => {
    const m = manifestFor(built, 'Acme', undefined, (l) => looks.has(l))
    expect(m).toMatchObject({ name: 'Acme', short_name: 'Acme' })
    expect(m.icons).toEqual(built.icons)
  })

  it('I5: ?icon=<look> points the app icons at that look, leaving shortcuts alone', () => {
    const m = manifestFor(built, 'Acme', 'dark', (l) => looks.has(l))
    expect(m.icons).toEqual([
      { src: '/icons/dark/icon-192.png', sizes: '192x192' },
      { src: '/icons/dark/icon-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
    ])
    expect(m.shortcuts).toEqual(built.shortcuts)
  })

  it('I5: an unknown or unsafe look keeps the standard icons', () => {
    for (const look of ['flame', '../etc', 'Dark', '']) {
      expect(manifestFor(built, 'Acme', look, (l) => looks.has(l)).icons).toEqual(built.icons)
    }
  })

  it('Voice edition sets start_url to /meetings, voice shortcuts, and defaults to voice icon', () => {
    const withVoice = new Set([...looks, 'voice'])
    const m = manifestFor(built, 'Hotsauce Voice', undefined, (l) => withVoice.has(l), 'voice')
    expect(m).toMatchObject({
      name: 'Hotsauce Voice',
      short_name: 'Hotsauce Voice',
      start_url: '/meetings?launch=home',
      description: 'Hotsauce Voice: bot-free meeting notes and dictation.',
    })
    expect(m.icons).toEqual([
      { src: '/icons/voice/icon-192.png', sizes: '192x192' },
      { src: '/icons/voice/icon-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
    ])
    expect(m.shortcuts).toEqual([
      expect.objectContaining({ name: 'Record now', url: '/meetings/start?instant=1' }),
      expect.objectContaining({ name: 'Quick dictate', url: '/dictate?record=1' }),
    ])
  })
})
