import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/renderApp'

describe('iPhone dictation (docs/PLAN-iphone-dictation.md)', () => {
  it('R6: connects an iPhone, shows its key once with the address, and disconnects it', async () => {
    const user = userEvent.setup()
    renderApp('/settings/apps')
    const card = await screen.findByTestId('iphone-dictation')
    await user.click(within(card).getByRole('button', { name: 'Connect an iPhone' }))
    await user.clear(within(card).getByLabelText('Name this iPhone'))
    await user.type(within(card).getByLabelText('Name this iPhone'), 'Rajiv’s iPhone')
    await user.click(within(card).getByRole('button', { name: 'Connect' }))

    const steps = await within(card).findByTestId('iphone-dictation-steps')
    const address = `${window.location.origin}/api/dictation/transcribe`
    expect(steps).toHaveTextContent(address)
    expect(steps).toHaveTextContent(/Bearer hdt_mock/)
    expect(steps).toHaveTextContent('Back Tap')
    expect(steps).toHaveTextContent('Action Button')
    await user.click(within(steps).getByRole('button', { name: 'Copy the address' }))
    expect(await navigator.clipboard.readText()).toBe(address)
    await user.click(within(steps).getByRole('button', { name: 'Copy the key' }))
    expect(await navigator.clipboard.readText()).toMatch(/^Bearer hdt_mock/)

    // Listed with Disconnect; the key isn't shown again once the steps are closed.
    const list = within(card).getByTestId('iphone-dictation-devices')
    expect(list).toHaveTextContent('Rajiv’s iPhone')
    await user.click(within(card).getByRole('button', { name: 'Done' }))
    expect(within(card).queryByTestId('iphone-dictation-steps')).toBeNull()
    await user.click(within(list).getByRole('button', { name: 'Disconnect Rajiv’s iPhone' }))
    expect(within(card).queryByTestId('iphone-dictation-devices')).toBeNull()
  })
})
