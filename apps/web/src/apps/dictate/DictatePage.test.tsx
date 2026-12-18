import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectLink, dictationApi } from '../../api/dictation'
import * as sounds from '../../lib/dictateSounds'
import { renderApp } from '../../test/renderApp'

const opened = vi.hoisted(() => ({ links: [] as string[] }))
vi.mock('./openAppLink', () => ({ openAppLink: (link: string) => opened.links.push(link) }))

afterEach(() => {
  opened.links = []
})

describe('Hotsauce Dictate page', () => {
  it('connects this Mac and the word lists, and sends the download to Settings', async () => {
    renderApp('/dictate')
    expect(await screen.findByTestId('dictate-connect')).toHaveTextContent('Connect this Mac')
    expect(screen.getByTestId('dictate-get-app-link')).toHaveAttribute(
      'href',
      '/settings/apps#mac-app',
    )
    // The download and the install steps live in Settings now.
    expect(screen.queryByTestId('mac-app-download')).toBeNull()
    expect(screen.queryByTestId('mac-app-install-steps')).toBeNull()
    expect(screen.getByRole('link', { name: 'Get the Mac app' })).toHaveAttribute(
      'href',
      '/settings/apps#mac-app',
    )
    expect(screen.getByText(/Double-tap/)).toBeInTheDocument()
    expect(await screen.findByTestId('dictate-no-devices')).toBeInTheDocument()
    const team = screen.getByTestId('dictate-words-team')
    expect(await within(team).findByText('Acme')).toBeInTheDocument()
    expect(screen.getByTestId('app-switch-dictate')).toHaveAttribute('aria-current', 'page')
  })

  it('connects this Mac: opens the app link and shows the code to paste', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    await user.click(await screen.findByTestId('dictate-connect'))
    const code = await screen.findByTestId('dictate-connect-code')
    expect(code.textContent).toMatch(/^hearth-dictate:\/\/connect\?token=hdt_mock/)
    expect(opened.links).toEqual([code.textContent])
    const devices = await screen.findByTestId('dictate-devices')
    expect(within(devices).getByText(/Mac connected/)).toBeInTheDocument()

    await user.click(within(devices).getByRole('button', { name: /Disconnect/ }))
    expect(await screen.findByTestId('dictate-no-devices')).toBeInTheDocument()
  })

  it('adds and removes my words', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const mine = await screen.findByTestId('dictate-words-mine')
    await within(mine).findByText('None yet.')
    await user.type(within(mine).getByRole('textbox'), 'Zorblax, Fly.io{Enter}')
    expect(await within(mine).findByText('Zorblax')).toBeInTheDocument()
    expect(within(mine).getByText('Fly.io')).toBeInTheDocument()
    await user.click(within(mine).getByRole('button', { name: 'Remove Zorblax' }))
    await waitFor(() => expect(within(mine).queryByText('Zorblax')).not.toBeInTheDocument())
  })
})

describe('also heard as (docs/PLAN-dictate-punctuation-and-fixes.md, H5)', () => {
  it('adds and removes the ways a word gets misheard', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const mine = await screen.findByTestId('dictate-words-mine')
    await within(mine).findByText('None yet.')
    await user.type(within(mine).getByRole('textbox'), 'Rajiv{Enter}')
    await user.click(await within(mine).findByRole('button', { name: 'Rajiv: also heard as' }))
    const editor = within(mine).getByTestId('dictate-heard-as-mine')
    expect(editor).toHaveTextContent('When Dictate hears one of these, it writes Rajiv')
    await user.type(within(editor).getByRole('textbox'), 'Rajeev, Rajeef{Enter}')
    expect(await within(mine).findByText('← Rajeev, Rajeef')).toBeInTheDocument()
    await user.click(within(editor).getByRole('button', { name: 'Remove Rajeef' }))
    expect(await within(mine).findByText('← Rajeev')).toBeInTheDocument()

    // Removing the word takes its spellings with it.
    await user.click(within(mine).getByRole('button', { name: 'Remove Rajiv' }))
    await within(mine).findByText('None yet.')
    expect(within(mine).queryByTestId('dictate-heard-as-mine')).toBeNull()
    await user.type(within(mine).getByRole('textbox'), 'Rajiv{Enter}')
    expect(
      await within(mine).findByRole('button', { name: 'Rajiv: also heard as' }),
    ).toBeInTheDocument()
    expect(within(mine).queryByText('← Rajeev')).toBeNull()
    expect(within(mine).queryByTestId('dictate-heard-as-mine')).toBeNull()
  })

  it('shows the team’s spellings next to the word', async () => {
    renderApp('/dictate')
    const team = await screen.findByTestId('dictate-words-team')
    expect(await within(team).findByText('← Amber')).toBeInTheDocument()
  })
})

describe('word list imports (docs/PLAN-dictate-polish.md R16–R18)', () => {
  it('previews a Wispr Flow list and adds it to the team words', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const team = await screen.findByTestId('dictate-words-team')
    expect(await within(team).findByText('← Amber')).toBeInTheDocument()
    const file = new File(['Acme\nRajeev,Rajiv\nAmber,Zorblax\n'], 'wispr.csv', {
      type: 'text/csv',
    })
    await user.upload(within(team).getByLabelText('Import a word list into team words'), file)
    const preview = await within(team).findByTestId('dictate-import-team')
    expect(preview).toHaveTextContent(
      'wispr.csv: 2 new words, 1 already there, 1 “also heard as” spelling, 1 left out',
    )
    expect(preview).toHaveTextContent('New: Rajiv, Zorblax')
    expect(preview).toHaveTextContent('Also heard as: Rajeev → Rajiv')
    // Nothing is saved before the member says so.
    expect(within(team).queryByRole('button', { name: 'Rajiv: also heard as' })).toBeNull()

    await user.click(within(preview).getByRole('button', { name: 'Add them' }))
    expect(
      await within(team).findByRole('button', { name: 'Rajiv: also heard as' }),
    ).toBeInTheDocument()
    expect(within(team).getByRole('button', { name: 'Zorblax: also heard as' })).toBeInTheDocument()
    expect(await within(team).findByText('← Rajeev')).toBeInTheDocument()
    expect(within(team).getByText('← Amber')).toBeInTheDocument()
    expect(within(team).queryByTestId('dictate-import-team')).toBeNull()
  })

  it('only adds: a word a teammate added since the page loaded stays (R18)', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const team = await screen.findByTestId('dictate-words-team')
    await within(team).findByText('← Amber')
    // A teammate adds a word after this page loaded its lists.
    await dictationApi.addWords('team', ['Kestrel'])
    const file = new File(['Zorblax\n'], 'words.txt', { type: 'text/plain' })
    await user.upload(within(team).getByLabelText('Import a word list into team words'), file)
    await user.click(
      within(await within(team).findByTestId('dictate-import-team')).getByRole('button', {
        name: 'Add them',
      }),
    )
    expect(
      await within(team).findByRole('button', { name: 'Zorblax: also heard as' }),
    ).toBeInTheDocument()
    expect(within(team).getByRole('button', { name: 'Kestrel: also heard as' })).toBeInTheDocument()
    expect(within(team).getByText('← Amber')).toBeInTheDocument()
  })

  it('says what a word list looks like when a file is not one', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const mine = await screen.findByTestId('dictate-words-mine')
    await within(mine).findByText('None yet.')
    const file = new File(['{"count": 3}'], 'notes.json', { type: 'application/json' })
    await user.upload(within(mine).getByLabelText('Import a word list into my words'), file)
    expect(await within(mine).findByRole('alert')).toHaveTextContent(
      'This file has no word list in it. A word list is one word per line, or a CSV, TSV or JSON file.',
    )
    await user.click(within(mine).getByRole('button', { name: 'Import…' }))
  })
})

describe('Dictate models (docs/PLAN-dictate-models.md)', () => {
  it('shows the models in use and saves my cleanup choice (R5)', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const line = await screen.findByTestId('dictate-models-line')
    expect(line).toHaveTextContent('Speech:Deepgram Nova-3')
    expect(line).toHaveTextContent('Offline:Cohere Transcribe 2 Nano or Apple, on the Mac')
    expect(line).toHaveTextContent('Cleanup:Claude Haiku 5.5')
    expect(within(screen.getByTestId('dictate-cleanup-fast')).getByRole('radio')).toBeChecked()
    expect(screen.getByRole('link', { name: 'Models' })).toHaveAttribute(
      'href',
      '/dictate/mac#models',
    )

    await user.click(within(screen.getByTestId('dictate-cleanup-careful')).getByRole('radio'))
    expect(await screen.findByText('Saved. Your next dictation uses it.')).toBeInTheDocument()
    expect(line).toHaveTextContent('Cleanup:Claude Sonnet 5.5')

    await user.click(within(screen.getByTestId('dictate-cleanup-off')).getByRole('radio'))
    await waitFor(() => expect(line).toHaveTextContent('Cleanup:Off'))
  })

  it('keeps my voice on the Mac when I pick On this Mac only (R7)', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const line = await screen.findByTestId('dictate-models-line')
    expect(within(screen.getByTestId('dictate-speech-online')).getByRole('radio')).toBeChecked()
    await user.click(within(screen.getByTestId('dictate-speech-device')).getByRole('radio'))
    expect(await screen.findByText('Saved. Your next dictation uses it.')).toBeInTheDocument()
    expect(line).toHaveTextContent('Speech:Cohere Transcribe 2 Nano or Apple, on the Mac only')
    expect(within(screen.getByTestId('dictate-cleanup-fast')).getByRole('radio')).toBeChecked()
  })
})

describe('Shortcut and sounds (docs/PLAN-dictate-send-and-sounds.md)', () => {
  it('saves my send key and sounds, and plays a sound I pick (R3)', async () => {
    const played = vi.spyOn(sounds, 'playDictateSound').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderApp('/dictate')
    const box = await screen.findByTestId('dictate-shortcuts')
    expect(screen.getByRole('link', { name: 'Shortcut and sounds' })).toHaveAttribute(
      'href',
      '/dictate/mac#shortcut',
    )
    expect(within(box).getByRole('radio', { name: 'Space' })).toBeChecked()
    expect(within(box).getByRole('radio', { name: 'Soft' })).toBeChecked()

    await user.click(within(box).getByRole('radio', { name: 'Return' }))
    expect(await within(box).findByText(/^Saved\./)).toBeInTheDocument()
    await user.click(within(box).getByRole('radio', { name: 'Chime' }))
    expect(played).toHaveBeenCalledWith('chime', 'start')
    await waitFor(() => expect(within(box).getByRole('radio', { name: 'Chime' })).toBeChecked())

    // Still mine after a reload.
    played.mockRestore()
  })
})

describe('Voice snippets (docs/PLAN-dictate-voice-snippets.md)', () => {
  it('adds, edits, rejects duplicates, and removes snippets in My snippets and shows Team snippets', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const team = await screen.findByTestId('dictate-snippets-team')
    expect(screen.getByRole('link', { name: 'Snippets' })).toHaveAttribute(
      'href',
      '/dictate/mac#snippets',
    )
    expect(await within(team).findByText('“support link”')).toBeInTheDocument()
    expect(within(team).getByText('https://hotsauce.work/help')).toBeInTheDocument()

    const mine = screen.getByTestId('dictate-snippets-mine')
    await within(mine).findByText('None yet.')
    await user.type(
      within(mine).getByLabelText('Trigger phrase for My snippets'),
      'my booking link',
    )
    await user.type(
      within(mine).getByLabelText('Replacement text for My snippets'),
      'https://hotsauce.work/book/ada',
    )
    await user.click(within(mine).getByRole('button', { name: 'Add snippet' }))
    expect(await within(mine).findByText('“my booking link”')).toBeInTheDocument()
    expect(within(mine).getByText('https://hotsauce.work/book/ada')).toBeInTheDocument()

    // Duplicate trigger rejected
    await user.type(
      within(mine).getByLabelText('Trigger phrase for My snippets'),
      'My Booking Link',
    )
    await user.type(within(mine).getByLabelText('Replacement text for My snippets'), 'other')
    await user.click(within(mine).getByRole('button', { name: 'Add snippet' }))
    expect(await within(mine).findByRole('alert')).toHaveTextContent('already in this snippet list')

    // Edit snippet
    await user.click(within(mine).getByRole('button', { name: 'Edit snippet my booking link' }))
    const editBox = within(mine).getByLabelText('Edit replacement text')
    await user.clear(editBox)
    await user.type(editBox, 'https://hotsauce.work/book/ada-new')
    await user.click(within(mine).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(within(mine).queryByRole('button', { name: 'Save' })).toBeNull())
    expect(within(mine).getByText('https://hotsauce.work/book/ada-new')).toBeInTheDocument()

    // Remove snippet
    await user.click(within(mine).getByRole('button', { name: 'Remove snippet my booking link' }))
    await within(mine).findByText('None yet.')
  })

  it('preserves a teammate’s concurrent team snippet and rejects angle brackets', async () => {
    const user = userEvent.setup()
    renderApp('/dictate')
    const team = await screen.findByTestId('dictate-snippets-team')
    await within(team).findByText('“support link”')

    // Reject angle brackets cleanly in the UI.
    await user.type(within(team).getByLabelText('Trigger phrase for Team snippets'), '<bad>')
    await user.type(within(team).getByLabelText('Replacement text for Team snippets'), 'nope')
    await user.click(within(team).getByRole('button', { name: 'Add snippet' }))
    expect(await within(team).findByRole('alert')).toHaveTextContent('cannot contain < or >')

    // A teammate adds a snippet after this page loaded.
    await dictationApi.setSnippets('team', [
      { trigger: 'support link', expansion: 'https://hotsauce.work/help' },
      { trigger: 'status page', expansion: 'https://status.hotsauce.work' },
    ])
    const triggerBox = within(team).getByLabelText('Trigger phrase for Team snippets')
    await user.clear(triggerBox)
    await user.type(triggerBox, 'office wifi')
    const expBox = within(team).getByLabelText('Replacement text for Team snippets')
    await user.clear(expBox)
    await user.type(expBox, 'HotsauceGuest')
    await user.click(within(team).getByRole('button', { name: 'Add snippet' }))

    expect(await within(team).findByText('“office wifi”')).toBeInTheDocument()
    expect(within(team).getByText('“status page”')).toBeInTheDocument()
  })
})

describe('connectLink', () => {
  it('carries the token and server as query parameters', () => {
    const url = new URL(connectLink('hdt_abc', 'https://office.example.com'))
    expect(url.protocol).toBe('hearth-dictate:')
    expect(url.searchParams.get('token')).toBe('hdt_abc')
    expect(url.searchParams.get('server')).toBe('https://office.example.com')
  })
})
