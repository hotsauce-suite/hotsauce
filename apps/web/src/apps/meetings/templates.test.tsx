// The template list is shared and kept in memory; a member's own templates must never reach
// whoever signs in next, even when the switch skips this page's sign-out.
import { renderHook, waitFor } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import { expect, it } from 'vitest'
import type { MeetingTemplate } from '../../api/types'
import { setCopyOwner, wipeCopies } from '../../lib/deviceCopy'
import { server } from '../../test/mockServer'
import { useTemplates } from './templates'

const adas: MeetingTemplate[] = [
  { id: 'general', name: 'General', description: '', source: 'builtin' },
  { id: 'ada-private', name: 'Ada’s private review', description: '', source: 'personal' },
]

it('never shows one member’s templates to the next, even if their own load fails', async () => {
  setCopyOwner('ada')
  server.use(http.get('/api/meetings/templates', () => HttpResponse.json(adas)))
  const first = renderHook(() => useTemplates())
  await waitFor(() => expect(first.result.current.map((t) => t.id)).toContain('ada-private'))
  first.unmount()

  // Another member signs in (another tab signed Ada out); their list doesn't load.
  setCopyOwner('grace')
  let asked = 0
  server.use(
    http.get('/api/meetings/templates', () => {
      asked += 1
      return HttpResponse.json({ error: 'unavailable' }, { status: 503 })
    }),
  )
  const second = renderHook(() => useTemplates())
  await waitFor(() => expect(asked).toBe(1))
  await new Promise((r) => setTimeout(r, 20))
  const third = renderHook(() => useTemplates())
  expect(second.result.current.map((t) => t.id)).not.toContain('ada-private')
  expect(third.result.current.map((t) => t.id)).not.toContain('ada-private')
  second.unmount()
  third.unmount()
})

it('loads again when device copies are wiped while the list is loading', async () => {
  setCopyOwner('ada')
  let asked = 0
  let released = false
  let release: () => void = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  server.use(
    http.get('/api/meetings/templates', async () => {
      asked += 1
      if (!released) await held
      return HttpResponse.json(adas)
    }),
  )
  const hook = renderHook(() => useTemplates())
  await waitFor(() => expect(asked).toBeGreaterThan(0))
  const before = asked
  // The organization's "Keep copies on devices" switch is off: /api/me's answer wipes copies.
  await wipeCopies()
  released = true
  release()
  await waitFor(() => expect(hook.result.current.map((t) => t.id)).toContain('ada-private'))
  expect(asked).toBeGreaterThan(before)
  hook.unmount()
})
