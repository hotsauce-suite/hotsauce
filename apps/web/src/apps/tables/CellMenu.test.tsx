import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CellMenu } from './Grid'

const props = { row: 5, column: 1, rows: 3, columns: 1, firstRow: 4, firstColumn: 1 }

describe('the cell menu', () => {
  it('in a sorted table, offers and deletes only the row clicked', () => {
    const onStructure = vi.fn()
    const view = render(<CellMenu {...props} sorted canInsert onStructure={onStructure} />)
    const button = view.getByTestId('delete-row')
    expect(button.textContent).toContain('Delete this row')
    fireEvent.click(button)
    expect(onStructure).toHaveBeenCalledWith({ kind: 'deleteRows', at: 5, count: 1 })
  })

  it('unsorted, deletes every selected row', () => {
    const onStructure = vi.fn()
    const view = render(<CellMenu {...props} sorted={false} canInsert onStructure={onStructure} />)
    fireEvent.click(view.getByTestId('delete-row'))
    expect(view.getByTestId('delete-row').textContent).toContain('Delete 3 rows')
    expect(onStructure).toHaveBeenCalledWith({ kind: 'deleteRows', at: 4, count: 3 })
  })

  it('at the column limit, inserting a column is turned off', () => {
    const view = render(
      <CellMenu {...props} sorted={false} canInsert={false} onStructure={vi.fn()} />,
    )
    expect((view.getByText('Insert a column to the left') as HTMLButtonElement).disabled).toBe(true)
  })
})
