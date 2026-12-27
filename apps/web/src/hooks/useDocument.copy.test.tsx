import 'fake-indexeddb/auto'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { api, fileCopyAddress } from '../api/client'
import { readCopy, setCopiesAllowed, setCopyOwner, wipeCopies } from '../lib/deviceCopy'
import { rememberMember } from '../lib/offlineStart'
import { useDocument } from './useDocument'

// A doc isn't read back after its own save, so the save itself keeps the offline copy current.

const SPACE = 'team'
const Q4 = 'docs/plans/q4-plan.md'

beforeEach(async () => {
  await wipeCopies()
  setCopiesAllowed(true)
})

it('keeps the saved text as the offline copy of the doc', async () => {
  const me = await api.me()
  const who = me.principal.userId
  setCopyOwner(who)
  rememberMember(
    { userId: who, email: `${who}@example.test`, name: who, handle: who, isAdmin: false },
    'Acme',
  )
  const { result } = renderHook(() => useDocument(SPACE, Q4, { idleCommitMs: 60_000 }))
  await waitFor(() => expect(result.current.state.status).toBe('ready'))
  const edited = `${result.current.getText()}\nSaved, then offline.\n`
  act(() => result.current.edit(edited))
  await act(() => result.current.commit())
  expect(result.current.state.saveState).toBe('committed')
  const address = fileCopyAddress(SPACE, Q4)
  expect(address).not.toBeNull()
  await waitFor(async () => {
    const kept = await readCopy(who, address as string)
    expect((kept?.body as { content?: string } | undefined)?.content).toBe(edited)
  })
})
