import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthState } from '../auth/AuthContext'
import { product } from '../brand/product'
import { phoneCallback } from '../lib/phone'
import { server, TEST_USER } from '../test/mockServer'
import PhoneConnectRoute from './PhoneConnectRoute'

// docs/PLAN-android.md R5: the Android app's widgets connect only after the member allows it.

const STATE = 'Abc_123-'.repeat(5)

function renderAt(path: string, auth: Partial<AuthState>) {
  const value = { mode: 'dev', status: 'signed-in', signOut: () => {}, ...auth } as AuthState
  const router = createMemoryRouter(
    [
      { path: '/phone/connect', element: <PhoneConnectRoute /> },
      { path: '/sign-in', element: <p>sign-in page</p> },
    ],
    { initialEntries: [path] },
  )
  render(
    <AuthContext.Provider value={value}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  )
  return router
}

afterEach(() => vi.unstubAllGlobals())

describe('/phone/connect', () => {
  it('asks separately before granting workspace access', async () => {
    const make = vi.fn()
    server.use(
      http.post('/api/tokens/iphone', () => {
        make()
        return HttpResponse.json({ token: 'hiw_test' })
      }),
    )
    renderAt(`/phone/connect?app=ios&view=workspace&state=${STATE}`, {})
    expect(await screen.findByText(TEST_USER)).toBeInTheDocument()
    expect(screen.getByText(/record meetings/)).toBeInTheDocument()
    expect(make).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Allow' }))
    expect(await screen.findByRole('link', { name: `Back to ${product()}` })).toHaveAttribute(
      'href',
      `hotsauce://connect?state=${STATE}&token=hiw_test`,
    )
    expect(make).toHaveBeenCalledOnce()
  })
  it('connects native Today with a phone key only after consent', async () => {
    const made: unknown[] = []
    server.use(
      http.post('/api/dictation/devices', async ({ request }) => {
        made.push(await request.json())
        return HttpResponse.json({ token: 'hpt_today' })
      }),
    )
    renderAt(`/phone/connect?app=ios&view=today&state=${STATE}`, {})
    expect(await screen.findByText(TEST_USER)).toBeInTheDocument()
    expect(screen.getByText(/mark tasks complete/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(made).toEqual([])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Allow' }))
    const back = await screen.findByRole('link', { name: `Back to ${product()}` })
    expect(back).toHaveAttribute('href', `hotsauce://connect?state=${STATE}&token=hpt_today`)
    expect(made).toEqual([{ name: 'iPhone Today', kind: 'phone', recording: false }])
  })

  it('R5: asks first, then makes a phone device and hands its token back to the app', async () => {
    const made: unknown[] = []
    server.use(
      http.post('/api/dictation/devices', async ({ request }) => {
        made.push(await request.json())
        return HttpResponse.json(
          { id: 'd1', kind: 'phone', name: 'Android phone', createdAt: '', token: 'hpt_secret' },
          { status: 201 },
        )
      }),
    )
    const user = userEvent.setup()
    renderAt(`/phone/connect?state=${STATE}`, {})
    expect(await screen.findByText(TEST_USER)).toBeInTheDocument()
    expect(made).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Allow' }))
    const back = await screen.findByRole('link', { name: `Back to ${product()}` })
    expect(made).toEqual([{ name: 'Android phone', kind: 'phone', recording: false }])
    expect(back).toHaveAttribute('href', phoneCallback(STATE, 'hpt_secret'))
    expect(back.getAttribute('href')).toMatch(
      /^intent:\/\/connect#Intent;scheme=hotsauce;package=work\.hotsauce\.app;S\.state=.+;S\.token=hpt_secret;end$/,
    )
  })

  it('grants Android recording only with a separate opt-in', async () => {
    const made: unknown[] = []
    server.use(
      http.post('/api/dictation/devices', async ({ request }) => {
        made.push(await request.json())
        return HttpResponse.json({ token: 'hpt_record' })
      }),
    )
    const user = userEvent.setup()
    renderAt(`/phone/connect?state=${STATE}`, {})
    const grant = await screen.findByRole('checkbox', { name: /allow recording/i })
    expect(grant).not.toBeChecked()
    await user.click(grant)
    expect(made).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Allow' }))
    await screen.findByRole('link', { name: `Back to ${product()}` })
    expect(made).toEqual([{ name: 'Android phone', kind: 'phone', recording: true }])
  })

  it('R5: Not now goes back to the app with no token', async () => {
    renderAt(`/phone/connect?state=${STATE}`, {})
    const no = await screen.findByRole('link', { name: 'Not now' })
    expect(no.getAttribute('href')).toContain('S.declined=1')
    expect(no.getAttribute('href')).not.toContain('S.token')
  })

  it('R5: refuses a link that didn’t come from the app', async () => {
    renderAt('/phone/connect?state=short', {})
    expect(await screen.findByText(/didn’t come from the app/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
  })

  it('R5: sends a signed-out member to sign in first, then back', async () => {
    const router = renderAt(`/phone/connect?state=${STATE}`, { status: 'signed-out' })
    expect(await screen.findByText('sign-in page')).toBeInTheDocument()
    expect(router.state.location.state).toEqual({ from: `/phone/connect?state=${STATE}` })
  })

  it('R5: refuses a token with characters an intent could misread', () => {
    expect(() => phoneCallback(STATE, 'hpt_a;S.x=1')).toThrow()
  })
})

// docs/PLAN-iphone-dictation.md I1: the iPhone app connects through the same page.
describe('/phone/connect?app=ios', () => {
  it('I1: asks to let this iPhone dictate, makes an iPhone device and hands its key back', async () => {
    const made: unknown[] = []
    server.use(
      http.post('/api/dictation/devices', async ({ request }) => {
        made.push(await request.json())
        return HttpResponse.json(
          { id: 'd2', kind: 'iphone', name: 'iPhone', createdAt: '', token: 'hdt_secret' },
          { status: 201 },
        )
      }),
    )
    const user = userEvent.setup()
    renderAt(`/phone/connect?state=${STATE}&app=ios`, {})
    expect(
      await screen.findByRole('heading', { name: 'Let this iPhone dictate?' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Allow' }))
    const back = await screen.findByRole('link', { name: `Back to ${product()}` })
    expect(made).toEqual([{ name: 'iPhone', kind: 'iphone' }])
    expect(back).toHaveAttribute('href', `hotsauce://connect?state=${STATE}&token=hdt_secret`)
  })

  it('I1: Not now goes back to the iPhone app with no key', async () => {
    renderAt(`/phone/connect?state=${STATE}&app=ios`, {})
    const no = await screen.findByRole('link', { name: 'Not now' })
    expect(no).toHaveAttribute('href', `hotsauce://connect?state=${STATE}&declined=1`)
  })
})
