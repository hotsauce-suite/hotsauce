import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthState } from '../auth/AuthContext'
import SignInRoute from './SignInRoute'

// The Mac app's sign-in page (docs/PLAN-mac-sign-in-window.md, W1 and W2).

type Handlers = Record<string, { postMessage: (m: unknown) => void }>

function inMacApp(handlers: Handlers) {
  Object.defineProperty(window, 'webkit', {
    value: { messageHandlers: handlers },
    configurable: true,
  })
}

function renderSignIn() {
  const value = { mode: 'clerk', status: 'signed-out', signOut: () => {} } as unknown as AuthState
  const router = createMemoryRouter(
    [{ id: 'root', path: '/', children: [{ path: 'sign-in', element: <SignInRoute /> }] }],
    { initialEntries: ['/sign-in'] },
  )
  render(
    <AuthContext.Provider value={value}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  )
}

afterEach(() => {
  delete (window as { webkit?: unknown }).webkit
})

describe('sign-in in the Mac app', () => {
  it('opens the app’s own sign-in window when the app has one (W1)', async () => {
    const sheet = vi.fn()
    const browser = vi.fn()
    inMacApp({
      hotsauceSignInSheet: { postMessage: sheet },
      hearthSignIn: { postMessage: browser },
    })
    renderSignIn()
    const button = await screen.findByRole('button', { name: 'Sign in with Google' })
    expect(screen.getByText(/small sign-in window/i)).toBeInTheDocument()
    expect(screen.queryByText(/browser/i)).not.toBeInTheDocument()
    await userEvent.click(button)
    expect(sheet).toHaveBeenCalledWith('start')
    expect(browser).not.toHaveBeenCalled()
    expect(screen.queryByText(/browser/i)).not.toBeInTheDocument()
  })

  it('keeps the browser hop for an older app without one (W2)', async () => {
    const browser = vi.fn()
    inMacApp({ hearthSignIn: { postMessage: browser } })
    renderSignIn()
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with your browser' }))
    expect(browser).toHaveBeenCalledWith('start')
  })
})
