import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GoogleContactsConsent from '../apps/people/GoogleContactsConsent'
import { setProduct } from '../brand/product'
import GoogleDriveConsent from './GoogleDriveConsent'

vi.mock('@clerk/react', () => ({
  useUser: () => ({ isLoaded: true, user: { externalAccounts: [{ provider: 'google' }] } }),
}))

afterEach(() => setProduct({ productName: 'Hotsauce' }))

describe('Google approval screens', () => {
  it('use the organization’s own name for the product', () => {
    setProduct({ productName: 'Acme' })
    render(<GoogleDriveConsent onRetry={() => {}} />)
    expect(screen.getByText(/Acme never changes or deletes files/)).toBeInTheDocument()
    expect(screen.queryByText(/Hotsauce/)).not.toBeInTheDocument()
  })

  it('in Contacts too', () => {
    setProduct({ productName: 'Acme' })
    render(<GoogleContactsConsent onRetry={() => {}} />)
    expect(screen.getByText(/Acme never changes or deletes contacts/)).toBeInTheDocument()
  })
})
