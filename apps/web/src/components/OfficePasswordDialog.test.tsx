import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { OfficePasswordDialog } from './OfficePasswordDialog'

describe('OfficePasswordDialog', () => {
  it('submits the entered password and cancels cleanly', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const onCancel = vi.fn()

    render(
      <OfficePasswordDialog
        fileName="secret.docx"
        error={null}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    )

    const submit = screen.getByTestId('office-password-submit')
    expect(submit).toBeDisabled()

    await user.type(screen.getByTestId('office-password-input'), 'topsecret')
    expect(submit).toBeEnabled()
    await user.click(submit)
    expect(onSubmit).toHaveBeenCalledWith('topsecret')

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('clears the password and refocuses on wrong-password retry, and locks while busy', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const onCancel = vi.fn()

    const { rerender } = render(
      <OfficePasswordDialog
        fileName="budget.xlsx"
        error={null}
        busy={false}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    )

    const input = screen.getByTestId('office-password-input') as HTMLInputElement
    await user.type(input, 'wrong')
    expect(input.value).toBe('wrong')

    rerender(
      <OfficePasswordDialog
        fileName="budget.xlsx"
        error={null}
        busy={true}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByTestId('office-password-submit')).toHaveTextContent('Unlocking…')
    expect(screen.getByTestId('office-password-submit')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()

    rerender(
      <OfficePasswordDialog
        fileName="budget.xlsx"
        error="The password is incorrect. Try again."
        busy={false}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByTestId('office-password-error')).toHaveTextContent(
      'The password is incorrect',
    )
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
  })
})
