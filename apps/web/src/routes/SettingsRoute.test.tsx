import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { calendarApi } from '../api/calendar'
import { tokensApi } from '../api/tokens'
import { server, TEST_USER } from '../test/mockServer'
import { renderApp } from '../test/renderApp'

describe('Settings: access tokens', () => {
  it('names no single AI tool, and starts with an empty token name', async () => {
    renderApp('/settings/connections')
    expect(
      await screen.findByRole('heading', { name: 'Connect an AI tool to Hotsauce' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/lets Claude Code, Codex, Cursor or a script work/)).toBeInTheDocument()
    expect(screen.getByTestId('token-name')).toHaveValue('')
    expect(screen.getByTestId('token-name')).toHaveAttribute('placeholder', 'My AI tool')
    expect(screen.getByTestId('token-create')).toBeDisabled()
  })

  it('creates a token, shows it once with one AI tool’s steps at a time, and revokes it', async () => {
    const user = userEvent.setup()
    renderApp('/settings/connections')
    expect(await screen.findByText('No tokens yet.')).toBeInTheDocument()

    const name = screen.getByTestId('token-name')
    await user.clear(name)
    await user.type(name, 'Laptop')
    await user.click(screen.getByTestId('token-create'))

    const secret = (await screen.findByTestId('token-secret')).textContent ?? ''
    expect(secret).toMatch(/^hth_/)
    const origin = window.location.origin
    // Claude Code first, alone.
    expect(screen.getByTestId('token-command').textContent).toBe(
      `claude mcp add --transport http --scope user hotsauce ${origin}/mcp --header "Authorization: Bearer ${secret}"`,
    )
    expect(screen.queryByTestId('token-desktop-config')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('ai-tool-claude-desktop'))
    expect(screen.queryByTestId('token-command')).not.toBeInTheDocument()
    const desktop = JSON.parse(screen.getByTestId('token-desktop-config').textContent ?? '')
    expect(desktop.mcpServers.hotsauce.env.MCP_AUTH).toBe(`Bearer ${secret}`)
    expect(desktop.mcpServers.hotsauce.args).toContain(`${origin}/mcp`)

    await user.click(screen.getByTestId('ai-tool-cursor'))
    const cursor = JSON.parse(screen.getByTestId('token-cursor-config').textContent ?? '')
    expect(cursor.mcpServers.hotsauce).toEqual({
      url: `${origin}/mcp`,
      headers: { Authorization: `Bearer ${secret}` },
    })

    await user.click(screen.getByTestId('ai-tool-codex'))
    expect(screen.getByTestId('token-codex-config').textContent).toContain(`url = "${origin}/mcp"`)
    expect(screen.getByTestId('token-codex-export').textContent).toBe(
      `export HOTSAUCE_TOKEN="${secret}"`,
    )

    await user.click(screen.getByTestId('ai-tool-other'))
    expect(screen.getByTestId('token-url').textContent).toBe(`${origin}/mcp`)
    expect(screen.getByTestId('token-header').textContent).toBe(`Authorization: Bearer ${secret}`)

    for (const tool of ['chatgpt', 'grok']) {
      await user.click(screen.getByTestId(`ai-tool-${tool}`))
      expect(screen.getByTestId('ai-tool-sign-in')).toHaveTextContent('doesn’t need a token')
      expect(screen.getByTestId('ai-tool-steps').textContent).not.toContain(secret)
    }

    const item = await screen.findByTestId('token-item')
    expect(within(item).getByText('Laptop')).toBeInTheDocument()
    expect(within(item).getByText(`hth_…${secret.slice(-4)}`)).toBeInTheDocument()
    // The list never carries the secret.
    expect(item.textContent).not.toContain(secret)

    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByTestId('token-secret')).not.toBeInTheDocument()

    await user.click(within(item).getByTestId('token-revoke'))
    await user.click(await screen.findByTestId('confirm-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('token-item')).not.toBeInTheDocument())
    expect(await tokensApi.list()).toEqual([])
  })

  it('one-click Copy setup prompt creates a token once, re-copies without duplicating, and clears on revoke', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderApp('/settings/connections')

    const btn = await screen.findByTestId('copy-setup-prompt')
    await user.click(btn)

    const banner = await screen.findByTestId('setup-prompt-copied')
    expect(banner.textContent).toContain('Copied! Paste it into Claude Code, Cursor, or Codex.')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain('/mcp')
    expect(writeText.mock.calls[0]?.[0]).toContain('Authorization header: Bearer hth_')

    const items = await screen.findAllByTestId('token-item')
    expect(items).toHaveLength(1)

    // Clicking the button again re-copies the same prompt without minting a second token.
    await user.click(btn)
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(await tokensApi.list()).toHaveLength(1)

    // Revoking the token clears the setup prompt banner.
    await user.click(within(items[0] as HTMLElement).getByTestId('token-revoke'))
    await user.click(await screen.findByTestId('confirm-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('setup-prompt-copied')).not.toBeInTheDocument())
  })

  it('is linked from the account menu', async () => {
    const { router } = renderApp('/docs')
    await userEvent.click(await screen.findByTestId('account-menu'))
    await userEvent.click(screen.getByTestId('menu-settings'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings'))
  })
})

describe('Settings: calendars', () => {
  const choice = (id: string) =>
    screen
      .getAllByTestId('calendar-choice')
      .find((el) => el.dataset.calendarId === id) as HTMLElement
  const box = (id: string) => within(choice(id)).getByRole('checkbox')

  it('lists the calendars with primary on and fixed, and saves the ticked ones', async () => {
    const sent: unknown[] = []
    server.use(
      http.put('/api/calendar/calendars', async ({ request }) => {
        sent.push(await request.clone().json())
        return undefined // on to the mock API's handler
      }),
    )
    const user = userEvent.setup()
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(3))
    expect(screen.getAllByTestId('calendar-choice').map((el) => el.dataset.calendarId)).toEqual([
      TEST_USER,
      'team@fake',
      'holidays@fake',
    ])
    expect(box(TEST_USER)).toBeChecked()
    expect(box(TEST_USER)).toBeDisabled()
    expect(box('team@fake')).not.toBeChecked()

    await user.click(box('team@fake'))
    await waitFor(() => expect(box('team@fake')).toBeChecked())
    await user.click(box('holidays@fake'))
    await waitFor(() => expect(box('holidays@fake')).toBeChecked())
    await user.click(box('team@fake'))
    await waitFor(() => expect(box('team@fake')).not.toBeChecked())
    // The full list of extra calendars each time, never primary.
    expect(sent).toEqual([
      { ids: ['team@fake'] },
      { ids: ['team@fake', 'holidays@fake'] },
      { ids: ['holidays@fake'] },
    ])
    expect((await calendarApi.calendars()).calendars.filter((c) => c.selected)).toEqual([
      expect.objectContaining({ id: TEST_USER, primary: true }),
      expect.objectContaining({ id: 'holidays@fake' }),
    ])

    // Clicking primary does nothing.
    await user.click(box(TEST_USER))
    expect(box(TEST_USER)).toBeChecked()
    expect(sent).toHaveLength(3)
  })

  it('never offers All meetings on a colleague’s calendar', async () => {
    server.use(
      http.get('/api/calendar/calendars', () =>
        HttpResponse.json({
          calendars: [
            { id: TEST_USER, name: TEST_USER, primary: true, selected: true },
            {
              id: 'sam@example.test',
              name: 'Sam',
              primary: false,
              selected: true,
              colleague: true,
            },
          ],
        }),
      ),
    )
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(2))
    expect(within(choice('sam@example.test')).queryByRole('combobox')).toBeNull()
  })

  it('can include a second account’s meetings and resets the choice on removal', async () => {
    const user = userEvent.setup()
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(3))
    await user.click(box('team@fake'))
    const picker = await screen.findByRole('combobox', {
      name: 'Meetings to include from Acme team',
    })
    expect(picker).toHaveValue('invited')
    await user.selectOptions(picker, 'personal')
    await waitFor(() => expect(picker).toHaveValue('personal'))
    await user.click(box('team@fake'))
    await waitFor(() => expect(box('team@fake')).not.toBeChecked())
    await user.click(box('team@fake'))
    await waitFor(() =>
      expect(within(choice('team@fake')).getByRole('combobox')).toHaveValue('invited'),
    )
  })

  it('shows what the server answered', async () => {
    server.use(
      http.put('/api/calendar/calendars', () =>
        HttpResponse.json({
          calendars: [
            { id: TEST_USER, name: TEST_USER, primary: true, selected: true },
            { id: 'team@fake', name: 'Acme team (renamed)', primary: false, selected: true },
          ],
        }),
      ),
    )
    const user = userEvent.setup()
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(3))
    await user.click(box('holidays@fake'))
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(2))
    expect(choice('team@fake')).toHaveTextContent('Acme team (renamed)')
    expect(box('team@fake')).toBeChecked()
  })

  it('says why when Google isn’t connected', async () => {
    server.use(
      http.get('/api/calendar/calendars', () =>
        HttpResponse.json(
          {
            error: {
              code: 'forbidden',
              message: 'Google Calendar refused access. Sign in with Google again.',
            },
          },
          { status: 403 },
        ),
      ),
    )
    renderApp('/settings/meetings')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Google Calendar refused access. Sign in with Google again.',
    )
    expect(screen.queryByTestId('calendar-choice')).toBeNull()
  })

  it('keeps the old choice and shows the error when saving fails', async () => {
    server.use(
      http.put('/api/calendar/calendars', () =>
        HttpResponse.json(
          { error: { code: 'forbidden', message: 'Reconnect Google to change calendars.' } },
          { status: 403 },
        ),
      ),
    )
    const user = userEvent.setup()
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(3))
    await user.click(box('team@fake'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Reconnect Google to change calendars.',
    )
    expect(box('team@fake')).not.toBeChecked()
  })

  // docs/PLAN-extra-calendars.md X6.
  it('says why an extra calendar shows nothing, and how to fix it', async () => {
    const sent: unknown[] = []
    server.use(
      http.get('/api/calendar/calendars', () =>
        HttpResponse.json({
          account: TEST_USER,
          calendars: [
            { id: TEST_USER, name: TEST_USER, primary: true, selected: true },
            { id: 'team@fake', name: 'Acme team', primary: false, selected: true, hidden: 4 },
            {
              id: 'side@fake',
              name: 'Side project',
              primary: false,
              selected: true,
              problem: 'Google won’t let you read this calendar. Ask its owner to share it.',
            },
            {
              id: 'gone@fake',
              name: 'gone@fake',
              primary: false,
              selected: true,
              missing: true,
              problem: 'Google can’t find this calendar any more.',
            },
            {
              id: 'board@fake',
              name: 'Board',
              primary: false,
              selected: false,
              freeBusyOnly: true,
              problem: 'Shared with you as free/busy only.',
            },
          ],
        }),
      ),
      http.put('/api/calendar/calendars', async ({ request }) => {
        sent.push(await request.json())
        return HttpResponse.json({ calendars: [] })
      }),
    )
    const user = userEvent.setup()
    renderApp('/settings/meetings')
    await waitFor(() => expect(screen.getAllByTestId('calendar-choice')).toHaveLength(5))

    expect(choice('side@fake')).toHaveTextContent('Ask its owner to share it.')
    expect(choice('gone@fake')).toHaveTextContent('No longer shared')
    expect(choice('gone@fake')).toHaveTextContent('can’t find this calendar')
    expect(box('gone@fake')).toBeEnabled()
    expect(box('board@fake')).toBeDisabled()
    expect(choice('board@fake')).toHaveTextContent('free/busy only')
    expect(screen.getByTestId('calendar-account')).toHaveTextContent(TEST_USER)

    expect(choice('team@fake')).toHaveTextContent(
      '4 upcoming meetings on this calendar aren’t shown because you’re not invited to them.',
    )
    await user.click(within(choice('team@fake')).getByRole('button', { name: 'Show all meetings' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({
      ids: ['team@fake', 'side@fake', 'gone@fake'],
      personal: ['team@fake'],
    })
  })
})

describe('Settings: Mac app', () => {
  it('offers the download, the zip and the first-install steps', async () => {
    renderApp('/settings/apps#mac-app')
    const section = await screen.findByTestId('mac-app')
    expect(within(section).getByRole('heading', { name: 'Mac app' })).toBeInTheDocument()
    // Sent here to install it, so the steps are open.
    expect(await within(section).findByTestId('mac-app-first-install')).toHaveAttribute('open')
    expect(await within(section).findByTestId('mac-app-download')).toHaveAttribute(
      'href',
      '/downloads/Hotsauce.dmg',
    )
    expect(within(section).getByTestId('mac-app-download-zip')).toHaveAttribute(
      'href',
      '/downloads/Hotsauce.zip',
    )
    expect(within(section).getByTestId('mac-app-install-steps')).toHaveTextContent('Open Anyway')
    // The setup link fills the Mac app's Workspace step with this server's address (R5).
    expect(within(section).getByTestId('mac-app-setup-link')).toHaveAttribute(
      'href',
      `hearth://setup?server=${encodeURIComponent(window.location.origin)}`,
    )
    expect(within(section).getByTestId('mac-app-install-steps')).toHaveTextContent(
      window.location.host,
    )
    expect(within(section).getByTestId('mac-app-open-privacy')).toHaveAttribute(
      'href',
      'x-apple.systempreferences:com.apple.preference.security',
    )
    expect(within(section).getByRole('link', { name: 'Dictate page' })).toHaveAttribute(
      'href',
      '/dictate/mac',
    )
  })

  it('points to the source when this server has no Mac app build', async () => {
    server.use(http.head('/downloads/Hotsauce.dmg', () => new HttpResponse(null, { status: 404 })))
    renderApp('/settings/apps')
    expect(await screen.findByTestId('mac-app-build-from-source')).toHaveAttribute(
      'href',
      expect.stringContaining('apps/dictate-mac/README.md'),
    )
    expect(screen.queryByTestId('mac-app-download')).toBeNull()
    expect(screen.queryByTestId('mac-app-download-zip')).toBeNull()
    expect(screen.queryByTestId('mac-app-install-steps')).toBeNull()
  })
})

// docs/PLAN-install-and-settings.md, S1–S5, regrouped by docs/PLAN-settings-pages.md.
describe('Settings: General, Apps, and the help strip', () => {
  // G1: the account, then what this device remembers, in one order.
  it('shows General’s sections in order, under one “On this device” label', async () => {
    renderApp('/settings')
    await screen.findByTestId('settings-weather')
    const order = [
      'settings-account',
      'settings-device-label',
      'settings-notifications',
      'single-keys',
      'settings-weather',
    ].map((id) => screen.getByTestId(id))
    for (let i = 1; i < order.length; i++) {
      const before = order[i - 1] as HTMLElement
      expect(
        before.compareDocumentPosition(order[i] as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${before.dataset.testid} before ${order[i]?.dataset.testid}`,
      ).toBeTruthy()
    }
    expect(screen.getByTestId('settings-device-label')).toHaveTextContent('On this device')
    // What moved to other pages isn't here any more.
    for (const gone of [
      'settings-install',
      'settings-breaks',
      'token-name',
      'calendar-choice',
      'mac-app',
      'theme-picker',
    ])
      expect(screen.queryByTestId(gone)).toBeNull()
  })

  it('gives Appearance a page of its own, next in the menu after General', async () => {
    renderApp('/settings/appearance')
    const page = await screen.findByTestId('settings-appearance')
    expect(within(page).getByTestId('theme-picker')).toBeInTheDocument()
    const nav = screen.getByTestId('settings-nav')
    const labels = within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent?.trim())
    expect(labels.slice(0, 2)).toEqual(['General', 'Appearance'])
  })

  // G2: AI tools and connected apps on Connections; Calendars moved to Tools → Meetings.
  it('puts AI tools on Connections and Calendars on Meetings', async () => {
    renderApp('/settings/connections')
    const page = await screen.findByTestId('settings-connections')
    const tools = within(page).getByTestId('settings-ai-tools')
    expect(tools).toHaveAttribute('id', 'ai-tools')
    expect(screen.queryByTestId('calendar-choice')).toBeNull()
    expect(screen.queryByTestId('settings-account')).toBeNull()
  })

  // T3: two sentences up front; what a token can do is folded away.
  it('keeps the AI tools intro short, with the detail folded', async () => {
    renderApp('/settings/connections')
    const tools = await screen.findByTestId('settings-ai-tools')
    const about = within(tools).getByTestId('ai-tools-about')
    expect(about.tagName).toBe('DETAILS')
    expect(about).not.toHaveAttribute('open')
    expect(within(about).getByText('What can a connected tool do?')).toBeInTheDocument()
    expect(about).toHaveTextContent('marked with the tool that made it')
    expect(within(about).getByRole('link', { name: 'agent brief' })).toHaveAttribute(
      'href',
      '/meetings/brief',
    )
    // Outside the fold: one short paragraph.
    const intro = [...tools.querySelectorAll(':scope > p')].map((p) => p.textContent ?? '')
    expect(intro).toHaveLength(1)
    expect(intro[0]?.length).toBeLessThan(260)
  })

  // G3: the Mac app, the web app and the Chrome extension.
  it('puts the Mac app, the web app and the Chrome extension on Hotsauce Apps', async () => {
    renderApp('/settings/apps')
    const install = await screen.findByTestId('settings-install')
    expect(within(install).getByRole('heading', { level: 2 })).toHaveTextContent('Hotsauce Apps')
    expect(within(install).getByTestId('mac-app')).toHaveAttribute('id', 'mac-app')
    expect(within(install).getByTestId('web-app')).toBeInTheDocument()
    expect(within(install).getByTestId('settings-extension')).toHaveAttribute(
      'href',
      '/meetings/extension',
    )
    expect(await within(install).findByTestId('mac-app-download')).toBeInTheDocument()
    expect(within(install).getByTestId('settings-install-button')).toBeInTheDocument()
    expect(
      screen.queryAllByRole('heading', { level: 2, name: /Mac app|Install app/ }),
    ).toHaveLength(0)
  })

  // docs/PLAN-android.md R5: phones are listed with the Android app and can be disconnected there.
  it('R5: lists the member’s phones on Apps and disconnects one', async () => {
    const user = userEvent.setup()
    const asked: string[] = []
    let revoked = ''
    server.use(
      http.get('/api/dictation/devices', ({ request }) => {
        const kind = new URL(request.url).searchParams.get('kind') ?? 'mac'
        asked.push(kind)
        return HttpResponse.json(
          kind === 'phone'
            ? [
                {
                  id: 'p1',
                  kind: 'phone',
                  name: 'Android phone',
                  createdAt: '2026-11-25T10:00:00Z',
                  lastUsedAt: null,
                  appVersion: null,
                },
              ]
            : [],
        )
      }),
      http.delete('/api/dictation/devices/:id', ({ params }) => {
        revoked = String(params.id)
        return new HttpResponse(null, { status: 204 })
      }),
    )
    renderApp('/settings/apps')
    const card = await screen.findByTestId('android-app')
    expect(within(card).getByRole('heading', { name: 'Android app' })).toBeInTheDocument()
    const phones = await within(card).findByTestId('android-phones')
    expect(phones).toHaveTextContent('Android phone')
    expect(asked).toContain('phone')
    await user.click(within(card).getByRole('button', { name: 'Disconnect Android phone' }))
    await waitFor(() => expect(within(card).queryByTestId('android-phones')).toBeNull())
    expect(revoked).toBe('p1')
  })

  // T1: the steps are there, folded until asked for.
  it('folds the Mac app’s first-install steps', async () => {
    renderApp('/settings/apps')
    const fold = await screen.findByTestId('mac-app-first-install')
    expect(fold.tagName).toBe('DETAILS')
    expect(fold).not.toHaveAttribute('open')
    expect(within(fold).getByText('How to install it the first time')).toBeInTheDocument()
    expect(within(fold).getByTestId('mac-app-install-steps')).toBeInTheDocument()
    expect(within(fold).getByTestId('mac-app-setup-link')).toBeInTheDocument()
  })

  // T2: inside the Mac app there's no install guide, only the newest build.
  function inMacApp(version?: string): () => void {
    const postMessage = vi.fn().mockResolvedValue('on')
    Object.assign(window, { webkit: { messageHandlers: { hearthNotifications: { postMessage } } } })
    if (version) Object.assign(window, { hotsauceMacApp: { version } })
    return () => {
      Reflect.deleteProperty(window, 'webkit')
      Reflect.deleteProperty(window, 'hotsauceMacApp')
    }
  }

  it('says you’re using the Mac app inside it, with no download', async () => {
    // A server that doesn't know the newest version: just the link to the newest build.
    server.use(http.get('/downloads/mac-app.json', () => new HttpResponse(null, { status: 404 })))
    const leave = inMacApp()
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(within(card).getByTestId('mac-app-in-use')).toHaveTextContent('Installed')
      expect(card).toHaveTextContent('You’re using it on this Mac.')
      // The app doesn't update itself, so the newest build is still one click away.
      expect(await within(card).findByTestId('mac-app-download-newest')).toHaveAttribute(
        'href',
        '/downloads/Hotsauce.dmg',
      )
      expect(screen.queryByTestId('mac-app-download')).toBeNull()
      expect(screen.queryByTestId('mac-app-first-install')).toBeNull()
    } finally {
      leave()
    }
  })

  // M5: the version, and whether it's the newest.
  it('says the Mac app is up to date when it runs the newest version', async () => {
    const leave = inMacApp('0.26.0')
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(within(card).getByTestId('mac-app-version')).toHaveTextContent('0.26.0')
      await waitFor(() =>
        expect(within(card).getByTestId('mac-app-in-use')).toHaveTextContent('Up to date'),
      )
      expect(within(card).queryByTestId('mac-app-update')).toBeNull()
    } finally {
      leave()
    }
  })

  it('offers the update and what’s new when the Mac app is behind', async () => {
    const leave = inMacApp('0.25.0')
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(await within(card).findByTestId('mac-app-update')).toHaveAttribute(
        'href',
        '/downloads/Hotsauce.dmg',
      )
      expect(within(card).getByTestId('mac-app-update-available')).toHaveTextContent(
        'Update available: 0.26.0.',
      )
      expect(within(card).getByTestId('mac-app-whats-new')).toHaveAttribute(
        'href',
        '/settings/whats-new',
      )
      expect(within(card).queryByTestId('mac-app-in-use')).toBeNull()
    } finally {
      leave()
    }
  })

  it('calls a Mac app too old to say its version out of date, once the newest one can', async () => {
    const leave = inMacApp()
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(await within(card).findByTestId('mac-app-update')).toBeInTheDocument()
      expect(card).toHaveTextContent('You’re using it on this Mac, an older version.')
    } finally {
      leave()
    }
  })

  // docs/PLAN-mac-self-update.md U8: an app that updates itself restarts into it.
  function inSelfUpdatingMacApp(version: string, reply: { state: string; version?: string }) {
    const notifications = vi.fn().mockResolvedValue('on')
    const update = vi.fn().mockResolvedValue(reply)
    Object.assign(window, {
      webkit: {
        messageHandlers: {
          hearthNotifications: { postMessage: notifications },
          hotsauceMacUpdate: { postMessage: update },
        },
      },
      hotsauceMacApp: { version },
    })
    return {
      update,
      leave: () => {
        Reflect.deleteProperty(window, 'webkit')
        Reflect.deleteProperty(window, 'hotsauceMacApp')
      },
    }
  }

  it('offers Restart to update when the Mac app has the update ready', async () => {
    const { update, leave } = inSelfUpdatingMacApp('0.25.0', { state: 'ready', version: '0.26.0' })
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      const restart = await within(card).findByTestId('mac-app-restart-update')
      expect(restart).toHaveTextContent('Restart to update')
      expect(within(card).getByTestId('mac-app-update-available')).toHaveTextContent(
        'Update available: 0.26.0.',
      )
      expect(within(card).queryByTestId('mac-app-update')).toBeNull()
      fireEvent.click(restart)
      await waitFor(() => expect(update).toHaveBeenCalledWith('install'))
    } finally {
      leave()
    }
  })

  it('names the new build when a ready update has the version already installed', async () => {
    const { leave } = inSelfUpdatingMacApp('0.26.0', { state: 'ready', version: '0.26.0' })
    Object.assign(window, { hotsauceMacApp: { version: '0.26.0', build: '1299' } })
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      await within(card).findByTestId('mac-app-restart-update')
      await waitFor(() =>
        expect(within(card).getByTestId('mac-app-update-available')).toHaveTextContent(
          'Update available: 0.26.0 (build 1300).',
        ),
      )
    } finally {
      leave()
    }
  })

  it('says the update is downloading instead of offering the download', async () => {
    const { leave } = inSelfUpdatingMacApp('0.25.0', { state: 'downloading', version: '0.26.0' })
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(await within(card).findByTestId('mac-app-update-downloading')).toHaveTextContent(
        'Downloading the update…',
      )
      expect(within(card).queryByTestId('mac-app-update')).toBeNull()
    } finally {
      leave()
    }
  })

  it('keeps the download when the Mac app can’t install the update itself', async () => {
    const { leave } = inSelfUpdatingMacApp('0.25.0', { state: 'available', version: '0.26.0' })
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('mac-app')
      expect(await within(card).findByTestId('mac-app-update')).toHaveAttribute(
        'href',
        '/downloads/Hotsauce.dmg',
      )
      expect(within(card).queryByTestId('mac-app-restart-update')).toBeNull()
    } finally {
      leave()
    }
  })

  // M6: in a browser, each connected Mac and its version.
  it('lists your Macs in a browser with the version each reported', async () => {
    server.use(
      http.get('/api/dictation/devices', () =>
        HttpResponse.json([
          {
            id: 'a',
            name: 'Studio',
            createdAt: '2026-11-01T00:00:00Z',
            lastUsedAt: null,
            appVersion: '0.26.0',
          },
          {
            id: 'b',
            name: 'Laptop',
            createdAt: '2026-11-01T00:00:00Z',
            lastUsedAt: null,
            appVersion: '0.14.4',
          },
          {
            id: 'c',
            name: 'Old Mac',
            createdAt: '2026-11-01T00:00:00Z',
            lastUsedAt: null,
            appVersion: null,
          },
        ]),
      ),
    )
    renderApp('/settings/apps')
    const macs = await screen.findByTestId('mac-app-your-macs')
    await waitFor(() => expect(within(macs).getAllByTestId('mac-app-device')).toHaveLength(3))
    const rows = within(macs)
      .getAllByTestId('mac-app-device')
      .map((r) => r.textContent)
    expect(rows[0]).toBe('Studioversion 0.26.0Up to date')
    expect(rows[1]).toBe('Laptopversion 0.14.4Update available')
    expect(rows[2]).toBe('Old Macan older versionUpdate available')
    expect(macs).toHaveTextContent('Version 0.26.0 is out')
  })

  it('shows no list of Macs to someone who has none', async () => {
    renderApp('/settings/apps')
    await screen.findByTestId('mac-app-download')
    expect(screen.queryByTestId('mac-app-your-macs')).toBeNull()
  })

  it('shows who is signed in, and signs out from the Account card', async () => {
    const signOut = vi.fn()
    renderApp('/settings', { signOut })
    const account = await screen.findByTestId('settings-account')
    await waitFor(() =>
      expect(within(account).getByTestId('settings-email')).toHaveTextContent(TEST_USER),
    )
    await userEvent.click(within(account).getByTestId('settings-sign-out'))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('offers Install in a browser, and says Installed in the installed app', async () => {
    const { unmount } = render()
    const install = await screen.findByTestId('settings-install')
    expect(within(install).getByTestId('settings-install-button')).toHaveTextContent('Install')
    await userEvent.click(within(install).getByTestId('settings-install-button'))
    expect(screen.getByTestId('install-sheet')).toBeInTheDocument()
    unmount()

    const real = window.matchMedia.bind(window)
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      ...real(query),
      matches: query === '(display-mode: standalone)',
    }))
    render()
    expect(await screen.findByTestId('settings-installed')).toHaveTextContent('Installed')
    expect(screen.queryByTestId('settings-install-button')).toBeNull()
    vi.restoreAllMocks()

    function render() {
      renderApp('/settings/apps')
      return { unmount: cleanup }
    }
  })

  it('tells iPhone users to install the web app from Safari', async () => {
    const ua = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      )
    try {
      renderApp('/settings/apps')
      const card = await screen.findByTestId('web-app')
      expect(card).toHaveTextContent('Home Screen from Safari')
      expect(card).not.toHaveTextContent('from Chrome')
    } finally {
      ua.mockRestore()
    }
  })

  // L3: the same strip on every page.
  it.each(['/settings', '/settings/connections', '/settings/apps'])(
    'links help, the FAQ and feedback, and shows the version, on %s',
    async (path) => {
      server.use(http.get('/api/feedback/status', () => HttpResponse.json({ enabled: true })))
      renderApp(path)
      const strip = await screen.findByTestId('settings-help')
      expect(within(strip).getByTestId('settings-help-docs')).toHaveAttribute(
        'href',
        'https://hotsauce.work/help',
      )
      expect(within(strip).getByTestId('settings-help-faq')).toHaveAttribute(
        'href',
        'https://hotsauce.work/faq',
      )
      expect(await within(strip).findByTestId('settings-feedback')).toHaveAttribute(
        'href',
        expect.stringMatching(/^\/feedback/),
      )
      expect(within(strip).getByTestId('settings-version')).toHaveTextContent('version 0.8.0')
      expect(within(strip).getByTestId('settings-reload')).toBeEnabled()
    },
  )
})

describe('Settings: apps connected by signing in', () => {
  it('shows the server address and the connected apps, and disconnects one', async () => {
    const user = userEvent.setup()
    renderApp('/settings/connections')
    expect(await screen.findByTestId('connect-url')).toHaveTextContent(
      `${window.location.origin}/mcp`,
    )
    const items = await screen.findAllByTestId('connection-item')
    const claude = items.find((i) => within(i).queryByText('Claude'))
    const chat = items.find((i) => within(i).queryByText('Team chat'))
    if (!claude || !chat) throw new Error('both demo connections should be listed')
    expect(within(claude).getByText('claude.ai')).toBeInTheDocument()
    expect(within(claude).queryByTestId('connection-team-only')).not.toBeInTheDocument()
    // A connection a group shares is marked, so nobody mistakes it for a personal one.
    expect(within(chat).getByTestId('connection-team-only')).toHaveTextContent('Team only')
    for (const item of [claude, chat]) {
      await user.click(within(item).getByTestId('connection-disconnect'))
      await user.click(await screen.findByTestId('confirm-dialog-confirm'))
    }
    expect(await screen.findByText(/Nothing connected yet/)).toBeInTheDocument()
  })
})
