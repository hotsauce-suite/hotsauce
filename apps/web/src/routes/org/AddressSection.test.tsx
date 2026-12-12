import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import type { AddressCheckResult, AddressState, OrgState } from '../../api/org'
import { server } from '../../test/mockServer'
import { AddressSection } from './AddressSection'

const address: AddressState = {
  url: 'https://office.acme.com',
  oldHosts: [
    { host: 'ancient.acme.com', setBy: 'host' },
    { host: 'before.acme.com', setBy: 'settings' },
  ],
  movedHere: false,
  envUrl: 'https://office.acme.com',
  clerkKey: 'live',
  pending: null,
}

const state = (a: AddressState = address) =>
  ({ address: a, lockedByEnv: {} }) as unknown as OrgState

const waitingOnClerk: AddressCheckResult = {
  url: 'https://hotsauce.acme.org',
  checks: [
    { id: 'address', state: 'ok', title: 'A new address', detail: 'https://hotsauce.acme.org' },
    { id: 'reaches', state: 'ok', title: 'The new address reaches this server', detail: 'Yes' },
    {
      id: 'clerk',
      state: 'todo',
      title: 'Move sign-in (Clerk) to the new address',
      detail: 'Change domain in Clerk',
      copy: 'hotsauce.acme.org',
    },
    {
      id: 'google',
      state: 'manual',
      title: 'Google sign-in knows the new address',
      detail: 'Add it',
      copy: 'https://clerk.hotsauce.acme.org/v1/oauth_callback',
    },
  ],
  clerkPublishableKey: 'pk_live_x',
  needsClerkKey: false,
  emailDomain: 'acme.org',
  emailDomainAllowed: false,
  ready: true,
  signInReady: false,
  clerkHost: 'clerk.hotsauce.acme.org',
}

describe('Settings → Workspace → Address (R10)', () => {
  it('shows where it lives and which old addresses forward, removable only when set here', () => {
    render(<AddressSection state={state()} onState={() => {}} />)
    expect(screen.getByTestId('address-current')).toHaveTextContent('office.acme.com')
    const old = screen.getByTestId('address-old')
    expect(old).toHaveTextContent('ancient.acme.com')
    expect(old).toHaveTextContent('set by the server’s environment')
    expect(screen.getAllByRole('button', { name: 'Stop forwarding' })).toHaveLength(1)
  })

  it('checks a new address, shows each step with values to copy, and arms the switch for Clerk', async () => {
    let moved: unknown = null
    server.use(
      http.post('*/api/admin/org/address/check', () => HttpResponse.json(waitingOnClerk)),
      http.post('*/api/admin/org/address/move', async ({ request }) => {
        moved = await request.json()
        return HttpResponse.json({ ok: true, pending: true, url: 'https://hotsauce.acme.org' })
      }),
    )
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    try {
      render(<AddressSection state={state()} onState={() => {}} />)
      await userEvent.type(screen.getByTestId('address-input'), 'hotsauce.acme.org')
      await userEvent.click(screen.getByTestId('address-check'))
      expect(await screen.findByTestId('address-check-reaches')).toHaveAttribute('data-state', 'ok')
      expect(screen.getByTestId('address-check-clerk')).toHaveAttribute('data-state', 'todo')
      expect(screen.getByTestId('address-check-google')).toHaveTextContent(
        'https://clerk.hotsauce.acme.org/v1/oauth_callback',
      )
      // Sign-in hasn't moved yet: no plain switch, but one that waits for Clerk.
      expect(screen.queryByTestId('address-switch')).toBeNull()
      await userEvent.click(screen.getByTestId('address-allow-domain'))
      await userEvent.click(screen.getByTestId('address-arm'))
      expect(moved).toMatchObject({
        url: 'https://hotsauce.acme.org',
        allowEmailDomain: true,
        when: 'when-clerk-moves',
      })
      expect(reload).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('won’t switch while the new address doesn’t reach this server', async () => {
    server.use(
      http.post('*/api/admin/org/address/check', () =>
        HttpResponse.json({
          ...waitingOnClerk,
          ready: false,
          checks: [
            waitingOnClerk.checks[0],
            { id: 'reaches', state: 'todo', title: 'Reaches', detail: 'Add a DNS record' },
          ],
        }),
      ),
    )
    render(<AddressSection state={state()} onState={() => {}} />)
    await userEvent.type(screen.getByTestId('address-input'), 'hotsauce.acme.org{Enter}')
    expect(await screen.findByTestId('address-check-reaches')).toHaveTextContent('Add a DNS record')
    expect(screen.getByTestId('address-switch')).toBeDisabled()
  })

  it('shows a move waiting on Clerk, which can be called off', async () => {
    const onState = vi.fn()
    server.use(
      http.delete('*/api/admin/org/address/pending', () =>
        HttpResponse.json(state({ ...address, pending: null })),
      ),
    )
    render(
      <AddressSection
        state={state({
          ...address,
          pending: {
            url: 'https://hotsauce.acme.org',
            clerkHost: 'clerk.hotsauce.acme.org',
            since: '2026-12-12T17:00:00Z',
          },
        })}
        onState={onState}
      />,
    )
    expect(screen.getByTestId('address-pending')).toHaveTextContent('clerk.hotsauce.acme.org')
    await userEvent.click(screen.getByTestId('address-cancel'))
    expect(onState).toHaveBeenCalled()
  })
})
