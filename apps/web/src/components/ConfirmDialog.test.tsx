import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useConfirm } from './ConfirmDialog'

function Harness({ danger = true }: { danger?: boolean }) {
  const { confirm, dialog } = useConfirm()
  const [result, setResult] = useState('idle')
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          void confirm({
            title: 'Delete item?',
            message: 'This cannot be undone.',
            confirmLabel: 'Delete',
            danger,
          }).then((ok) => setResult(ok ? 'confirmed' : 'cancelled'))
        }}
      >
        Trigger
      </button>
      <span data-testid="result">{result}</span>
      {dialog}
    </div>
  )
}

describe('ConfirmDialog / useConfirm', () => {
  it('resolves true when confirmed and false when cancelled or escaped', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    expect(screen.getByRole('dialog', { name: 'Delete item?' })).toBeInTheDocument()
    expect(screen.getByTestId('confirm-dialog-message')).toHaveTextContent('This cannot be undone.')

    await user.click(screen.getByTestId('confirm-dialog-confirm'))
    await waitFor(() => expect(screen.getByTestId('result')).toHaveTextContent('confirmed'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    await user.click(screen.getByTestId('confirm-dialog-cancel'))
    await waitFor(() => expect(screen.getByTestId('result')).toHaveTextContent('cancelled'))

    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('result')).toHaveTextContent('cancelled')
  })
})
