import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { mockApi } from '../test/mockServer'
import { renderWithSession } from '../test/renderWithSession'
import { FolderPicker } from './FolderPicker'

function renderPicker(onConfirm = vi.fn()) {
  renderWithSession(
    <FolderPicker
      space="team"
      title="Move “welcome”"
      confirmLabel="Move here"
      onConfirm={onConfirm}
      onClose={() => {}}
    />,
  )
  return onConfirm
}

const teamFolders = () =>
  [...mockApi().repo.space('team').files.keys()].filter((p) => p.endsWith('/.gitkeep'))

describe('FolderPicker', () => {
  it('New folder creates a folder inside the one shown and opens it', async () => {
    const onConfirm = renderPicker()
    await userEvent.click(await screen.findByRole('button', { name: 'plans' }))
    await screen.findByText('No folders inside this one.')

    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), 'Q1 Budget{Enter}')

    await waitFor(() => expect(teamFolders()).toContain('docs/plans/q1-budget/.gitkeep'))
    expect(await screen.findByRole('button', { name: 'q1-budget' })).toHaveClass('font-medium')
    expect(screen.queryByLabelText('New folder name')).toBeNull()
    expect(screen.getByRole('button', { name: 'Move here' })).toHaveFocus()

    await userEvent.click(screen.getByRole('button', { name: 'Move here' }))
    expect(onConfirm).toHaveBeenCalledWith('docs/plans/q1-budget')
  })

  it('an empty name shows a plain error and creates nothing', async () => {
    renderPicker()
    await screen.findByRole('button', { name: 'plans' })
    const before = teamFolders()
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), '   {Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Type a name for the folder.')
    expect(teamFolders()).toEqual(before)
  })

  it('a name that is already here shows a plain error and creates nothing', async () => {
    renderPicker()
    await screen.findByRole('button', { name: 'plans' })
    const commits = mockApi().repo.space('team').commits.length
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), 'Plans{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There’s already something called “plans” here.',
    )
    expect(mockApi().repo.space('team').commits.length).toBe(commits)
  })

  it('Escape closes the name box without closing the picker', async () => {
    const onClose = vi.fn()
    renderWithSession(
      <FolderPicker
        space="team"
        title="Pick"
        confirmLabel="Move here"
        onConfirm={vi.fn()}
        onClose={onClose}
      />,
    )
    await screen.findByRole('button', { name: 'plans' })
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), 'x{Escape}')
    expect(screen.queryByLabelText('New folder name')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'New folder' })).toHaveFocus()
  })
  it('New folder works in the folder the item is already in', async () => {
    // Moving docs/welcome.md: "docs" itself can't be chosen, but a new folder inside it can.
    const onConfirm = vi.fn()
    renderWithSession(
      <FolderPicker
        space="team"
        title="Pick"
        confirmLabel="Move here"
        disabled={(f) => f === 'docs'}
        onConfirm={onConfirm}
        onClose={() => {}}
      />,
    )
    await screen.findByRole('button', { name: 'plans' })
    expect(screen.getByRole('button', { name: 'Move here' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), 'Old Drafts{Enter}')
    await screen.findByRole('button', { name: 'old-drafts' })
    await userEvent.click(screen.getByRole('button', { name: 'Move here' }))
    expect(onConfirm).toHaveBeenCalledWith('docs/old-drafts')
  })

  it('pressing Enter twice makes the folder once', async () => {
    renderPicker()
    await screen.findByRole('button', { name: 'plans' })
    const commits = mockApi().repo.space('team').commits.length
    await userEvent.click(screen.getByRole('button', { name: 'New folder' }))
    await userEvent.type(screen.getByLabelText('New folder name'), 'Twice{Enter}{Enter}')
    await screen.findByRole('button', { name: 'twice' })
    expect(mockApi().repo.space('team').commits.length).toBe(commits + 1)
  })
})
