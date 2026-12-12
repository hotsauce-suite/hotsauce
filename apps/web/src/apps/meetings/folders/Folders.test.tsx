import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { meetingsApi } from '../../../api/meetings'
import { seedMeetingFolders } from '../../../mocks/meetingSeed'
import { mockApi } from '../../../test/mockServer'
import { renderApp } from '../../../test/renderApp'

// Folders in Meetings (docs/PLAN-meeting-folders.md R8–R10).

const ADA = { name: 'Ada Lovelace', email: 'ada@example.test' }

/** After the personal space is seeded on first use, two filed Acme calls and an empty Hiring. */
async function seedFolders() {
  await meetingsApi.list()
  seedMeetingFolders(mockApi().repo, 'ada', ADA)
}

const sidebarFolders = () => screen.findByTestId('meeting-folders')
const kickoffRow = () =>
  waitFor(() => {
    const items = within(screen.getByTestId('meeting-list')).getAllByTestId('meeting-item')
    const link = items.find((el) => el.textContent?.includes('Acme kickoff'))
    if (!link)
      throw new Error(`no Acme kickoff row in ${items.map((i) => i.textContent).join(' | ')}`)
    return link.closest('li') as HTMLElement
  })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Meetings sidebar folders (R8)', () => {
  it('lists folders with their counts and opens one', async () => {
    await seedFolders()
    const user = userEvent.setup()
    const { router } = renderApp('/meetings')
    const section = await sidebarFolders()
    const folders = await within(section).findAllByTestId('meeting-folder')
    expect(folders.map((f) => f.dataset.folder)).toEqual(['Acme', 'Hiring'])
    expect(folders[0]).toHaveTextContent('2')

    await user.click(folders[0] as HTMLElement)
    await waitFor(() => expect(router.state.location.pathname).toBe('/meetings/folder/ada/Acme'))
    const page = await screen.findByTestId('folder-page')
    await waitFor(() => expect(within(page).getAllByTestId('meeting-item')).toHaveLength(2))
    expect(within(page).getByText('Acme pilot scoping')).toBeInTheDocument()
  })

  it('makes a new folder in the member’s personal space', async () => {
    const user = userEvent.setup()
    renderApp('/meetings')
    const section = await sidebarFolders()
    expect(await within(section).findByText(/Use \+ to add a folder/)).toBeInTheDocument()
    await user.click(within(section).getByTestId('new-meeting-folder'))
    await user.type(within(section).getByTestId('new-folder-name'), 'Board{Enter}')
    await waitFor(() =>
      expect(
        within(section)
          .getAllByTestId('meeting-folder')
          .map((f) => f.dataset.folder),
      ).toEqual(['Board']),
    )
    expect(mockApi().repo.space('ada').files.has('meetings/Board/.gitkeep')).toBe(true)
  })

  it('renames a folder and removes one, putting its meetings back; the open page follows', async () => {
    await seedFolders()
    const user = userEvent.setup()
    const { router } = renderApp('/meetings/folder/ada/Acme')
    const section = await sidebarFolders()
    await within(section).findAllByTestId('meeting-folder')

    await user.click(within(section).getAllByTestId('meeting-folder-menu')[0] as HTMLElement)
    await user.click(await screen.findByTestId('rename-folder'))
    const box = within(section).getByTestId('rename-folder-name')
    await user.clear(box)
    await user.type(box, 'Acme Corp{Enter}')
    await waitFor(() =>
      expect(
        within(section)
          .getAllByTestId('meeting-folder')
          .map((f) => f.dataset.folder),
      ).toEqual(['Acme Corp', 'Hiring']),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/meetings/folder/ada/Acme%20Corp'),
    )

    await user.click(within(section).getAllByTestId('meeting-folder-menu')[0] as HTMLElement)
    await user.click(await screen.findByTestId('remove-folder'))
    expect(await screen.findByTestId('confirm-dialog-message')).toHaveTextContent(
      'Remove the folder Acme Corp? Its 2 meetings go back to All meetings.',
    )
    await user.click(screen.getByTestId('confirm-dialog-confirm'))
    await waitFor(() =>
      expect(
        within(section)
          .getAllByTestId('meeting-folder')
          .map((f) => f.dataset.folder),
      ).toEqual(['Hiring']),
    )
    await waitFor(() => expect(router.state.location.pathname).toBe('/meetings'))
    const files = [...mockApi().repo.space('ada').files.keys()]
    expect(
      files.filter((p) => p.includes('acme-pilot-scoping')).every((p) => !p.includes('Acme Corp')),
    ).toBe(true)
  })
})

describe('Move to folder and Add to (R9, R10)', () => {
  it('files a meeting from its row', async () => {
    await seedFolders()
    const user = userEvent.setup()
    renderApp('/meetings')
    const row = await kickoffRow()
    await user.click(within(row).getByTestId('row-move-to-folder'))
    const options = await screen.findAllByTestId('move-to-folder-option')
    expect(options.map((o) => o.textContent)).toEqual(['Acme', 'Hiring'])
    await user.click(options[1] as HTMLElement)
    await waitFor(async () =>
      expect(within(await kickoffRow()).getByTestId('row-folder')).toHaveTextContent('Hiring'),
    )
    const files = [...mockApi().repo.space('ada').files.keys()]
    expect(files.some((p) => /^meetings\/Hiring\/\d{4}\/\d{2}\/.*acme-kickoff\.md$/.test(p))).toBe(
      true,
    )
    expect(files.some((p) => /^meetings\/Hiring\/.*acme-kickoff\.transcript\.md$/.test(p))).toBe(
      true,
    )
  })

  it('suggests Acme on the unfiled kickoff; ✓ files it there', async () => {
    await seedFolders()
    const user = userEvent.setup()
    renderApp('/meetings')
    const row = await kickoffRow()
    const chip = await within(row).findByTestId('folder-suggestion')
    expect(chip).toHaveTextContent('Add to Acme')
    await user.click(within(chip).getByTestId('folder-suggestion-accept'))
    await waitFor(async () =>
      expect(within(await kickoffRow()).getByTestId('row-folder')).toHaveTextContent('Acme'),
    )
    expect(screen.queryByTestId('folder-suggestion')).toBeNull()
  })

  it('✕ hides the suggestion and keeps it hidden', async () => {
    await seedFolders()
    const user = userEvent.setup()
    renderApp('/meetings')
    const row = await kickoffRow()
    const chip = await within(row).findByTestId('folder-suggestion')
    await user.click(within(chip).getByTestId('folder-suggestion-dismiss'))
    await waitFor(() => expect(screen.queryByTestId('folder-suggestion')).toBeNull())
    expect(mockApi().meetings.dismissed.size).toBe(1)
  })

  it('in the note: Add to moves the open note and follows it; the Mac menu opens the picker', async () => {
    await seedFolders()
    const user = userEvent.setup()
    const files = [...mockApi().repo.space('ada').files.keys()]
    const kickoff = files.find((p) => /^meetings\/\d{4}\/\d{2}\/.*acme-kickoff\.md$/.test(p))
    const { router } = renderApp(`/meetings/ada/${kickoff}`)
    const chip = await screen.findByTestId('folder-suggestion')

    // File → Move to Folder… in the Mac app (R11) opens the same menu.
    await waitFor(() => expect(window.hotsauceMeetingFolder).toBeDefined())
    let opened = false
    await waitFor(() => {
      opened = window.hotsauceMeetingFolder?.open() ?? false
      expect(opened).toBe(true)
    })
    expect(await screen.findByRole('menu', { name: 'Move to folder' })).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(within(chip).getByTestId('folder-suggestion-accept'))
    await waitFor(() =>
      expect(decodeURIComponent(router.state.location.pathname)).toMatch(
        /^\/meetings\/ada\/meetings\/Acme\/\d{4}\/\d{2}\/.*acme-kickoff\.md$/,
      ),
    )
    await waitFor(() => expect(screen.getByTestId('move-to-folder')).toHaveTextContent('In Acme'))
  })
})
