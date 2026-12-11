import { describe, expect, it } from 'vitest'
import { areaOf, currentScreen, deviceOf } from './screen'

describe('the screen Ask is told about (G13)', () => {
  it('names the app the way the rail does', () => {
    expect(areaOf('/meetings/abc')).toBe('Meetings')
    expect(areaOf('/tasks')).toBe('Tasks')
    expect(areaOf('/notes/trash')).toBe('Notes')
    expect(areaOf('/settings/appearance')).toBe('Settings')
    expect(areaOf('/pages/x')).toBe('Pages')
    expect(areaOf('/')).toBe('the home page')
    expect(areaOf('/tasksX')).toBe('the home page')
  })

  it('tells the Mac app, a Mac, Windows and a phone apart', () => {
    const mac = 'MacIntel Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    expect(deviceOf({ macApp: true, platform: mac, coarse: false })).toBe('mac-app')
    expect(deviceOf({ macApp: false, platform: mac, coarse: false })).toBe('mac')
    expect(
      deviceOf({ macApp: false, platform: 'Win32 Mozilla/5.0 (Windows NT 10.0)', coarse: false }),
    ).toBe('windows')
    expect(
      deviceOf({
        macApp: false,
        platform: 'iPhone Mozilla/5.0 (iPhone; like Mac OS X)',
        coarse: true,
      }),
    ).toBe('phone')
    expect(deviceOf({ macApp: false, platform: 'Linux armv8l Android 14', coarse: true })).toBe(
      'phone',
    )
  })

  it('reads the current page and caps a long address', () => {
    const screen = currentScreen(`/docs/${'a'.repeat(400)}`)
    expect(screen.app).toBe('Docs')
    expect(screen.path).toHaveLength(300)
  })
})
