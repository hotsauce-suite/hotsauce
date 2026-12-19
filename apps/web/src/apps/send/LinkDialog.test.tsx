import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DeckLinkView } from '../../api/send'
import { LinkDialog } from './LinkDialog'

afterEach(() => {
  vi.useRealTimers()
})

it.each([
  ['2026-12-18T08:59:00-05:00', '2026-12-18T09:00:00-05:00'],
  ['2026-12-18T09:01:00-05:00', '2026-12-18T09:00:00-05:00'],
  ['2026-12-19T00:01:00+09:00', '2026-12-19T00:00:00+09:00'],
])('preserves the exact deadline on a name edit at %s', (now, expiresAt) => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  const link: DeckLinkView = {
    id: 'link',
    name: 'Old',
    token: 'token',
    url: '/d/token',
    active: true,
    expired: Date.now() >= Date.parse(expiresAt),
    requireEmail: true,
    hasPasscode: false,
    expiresAt,
    allowDownload: false,
    created: '2026-12-01T00:00:00Z',
    createdBy: 'sender@example.org',
    visits: 0,
    lastViewedAt: null,
  }
  const onSubmit = vi.fn()
  render(
    <LinkDialog
      open
      link={link}
      saving={false}
      error={null}
      onClose={() => {}}
      onSubmit={onSubmit}
    />,
  )
  fireEvent.change(screen.getByTestId('send-link-name'), { target: { value: 'New' } })
  fireEvent.click(screen.getByTestId('send-link-save'))
  expect(onSubmit).toHaveBeenCalledWith({ name: 'New', requireEmail: true, allowDownload: false })
  fireEvent.click(screen.getByRole('button', { name: 'Never' }))
  fireEvent.click(screen.getByTestId('send-link-save'))
  expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ expiresAt: null }))
})
