import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import { server } from '../test/mockServer'
import { renderApp } from '../test/renderApp'
import { withoutVia } from './HistoryPanel'

describe('HistoryPanel', () => {
  it('names the AI tool behind an agent’s change: "Sam Okafor via Cursor"', async () => {
    const user = userEvent.setup()
    renderApp('/docs/team/docs/plans/hiring.md')
    await user.click(await screen.findByTestId('history-toggle'))
    const [item] = await screen.findAllByTestId('history-item')
    expect(item).toBeDefined()
    const row = within(item as HTMLElement)
    expect(row.getByText(/via Cursor/)).toBeInTheDocument()
    expect((item as HTMLElement).textContent).toContain('Sam Okafor via Cursor')
    expect((item as HTMLElement).textContent).not.toContain('Hotsauce-Via')
  })

  it('drops only the Hotsauce-Via trailer from the message', () => {
    expect(withoutVia('docs: edit "Q4"\n\nHotsauce-Via: mcp (client "Cursor")')).toBe(
      'docs: edit "Q4"',
    )
    expect(withoutVia('docs: edit "Q4"\n\nHearth-Via: mcp (client "Cursor")')).toBe(
      'docs: edit "Q4"',
    )
    expect(withoutVia('docs: edit "Q4"')).toBe('docs: edit "Q4"')
    expect(withoutVia('Hotsauce-Via: kept as a subject')).toBe('Hotsauce-Via: kept as a subject')
    // A Via line a person typed in the body stays; only the last paragraph holds trailers.
    expect(
      withoutVia('Notes\n\nHotsauce-Via: typed by hand\n\nHotsauce-Via: mcp (client "Cursor")'),
    ).toBe('Notes\n\nHotsauce-Via: typed by hand')
    expect(withoutVia('Save\n\nHotsauce-Label: v2\nHotsauce-Via: mcp')).toBe(
      'Save\n\nHotsauce-Label: v2',
    )
  })
  it('says a version couldn’t load instead of showing no changes', async () => {
    const fail = () =>
      HttpResponse.json({ error: { code: 'internal', message: 'down' } }, { status: 500 })
    server.use(http.get('*/diff', fail), http.get('*/show', fail))
    const user = userEvent.setup()
    renderApp('/docs/team/docs/plans/hiring.md')
    await user.click(await screen.findByTestId('history-toggle'))
    const [item] = await screen.findAllByTestId('history-item')
    await user.click(item as HTMLElement)
    expect(await screen.findByTestId('history-load-failed')).toBeInTheDocument()
  })
  it('shows an empty version, not an error, when the file wasn’t there in that version', async () => {
    const missing = () =>
      HttpResponse.json({ error: { code: 'not_found', message: 'no' } }, { status: 404 })
    server.use(http.get('*/diff', missing), http.get('*/show', missing))
    const user = userEvent.setup()
    renderApp('/docs/team/docs/plans/hiring.md')
    await user.click(await screen.findByTestId('history-toggle'))
    const [item] = await screen.findAllByTestId('history-item')
    await user.click(item as HTMLElement)
    await screen.findByText(/This version|Changes/)
    await new Promise((r) => setTimeout(r, 200))
    expect(screen.queryByTestId('history-load-failed')).not.toBeInTheDocument()
  })
})
