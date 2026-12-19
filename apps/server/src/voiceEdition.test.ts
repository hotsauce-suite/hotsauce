import { describe, expect, it } from 'vitest'
import { loadConfig } from './config'
import { VOICE_TOOLS } from './mcp/server'

describe('Hotsauce Voice edition (APP_EDITION=voice)', () => {
  it('defaults PRODUCT_NAME to Hotsauce Voice when APP_EDITION=voice', () => {
    const voice = loadConfig({ AUTH_MODE: 'dev', APP_EDITION: 'voice' })
    expect(voice.APP_EDITION).toBe('voice')
    expect(voice.PRODUCT_NAME).toBe('Hotsauce Voice')

    const custom = loadConfig({
      AUTH_MODE: 'dev',
      APP_EDITION: 'voice',
      PRODUCT_NAME: 'Haven Voice',
    })
    expect(custom.PRODUCT_NAME).toBe('Haven Voice')

    const full = loadConfig({ AUTH_MODE: 'dev' })
    expect(full.APP_EDITION).toBe('full')
    expect(full.PRODUCT_NAME).toBe('Hotsauce')
  })

  it('scopes MCP VOICE_TOOLS strictly to meetings, calendar, search, share_link, and how_to', () => {
    expect(VOICE_TOOLS.has('list_meetings')).toBe(true)
    expect(VOICE_TOOLS.has('get_meeting')).toBe(true)
    expect(VOICE_TOOLS.has('search')).toBe(true)
    expect(VOICE_TOOLS.has('list_events')).toBe(true)
    expect(VOICE_TOOLS.has('share_link')).toBe(true)

    expect(VOICE_TOOLS.has('list_tasks')).toBe(false)
    expect(VOICE_TOOLS.has('add_task')).toBe(false)
    expect(VOICE_TOOLS.has('list_boards')).toBe(false)
    expect(VOICE_TOOLS.has('list_clips')).toBe(false)
    expect(VOICE_TOOLS.has('get_agent_brief')).toBe(false)
    expect(VOICE_TOOLS.has('write_file')).toBe(false)
  })
})
