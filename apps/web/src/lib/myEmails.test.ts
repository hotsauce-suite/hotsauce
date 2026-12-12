import { describe, expect, it } from 'vitest'
import { amongEmails, isMyEmail, myEmails, shownEmail } from './myEmails'

// docs/PLAN-member-addresses.md A8.

const ada = {
  email: 'ada@old.test',
  shownEmail: 'ada@new.test',
  emails: ['ada@old.test', 'ada@new.test'],
}

describe('a member’s addresses in the web app', () => {
  it('shows the newest address, and counts every address as them', () => {
    expect(shownEmail(ada)).toBe('ada@new.test')
    expect(isMyEmail(ada, 'ADA@old.test')).toBe(true)
    expect(isMyEmail(ada, 'Ada <ada@new.test>')).toBe(true)
    expect(isMyEmail(ada, 'bo@new.test')).toBe(false)
    expect(isMyEmail(ada, '')).toBe(false)
    expect(isMyEmail(null, 'ada@old.test')).toBe(false)
    expect(amongEmails(myEmails(ada), ' ada@NEW.test ')).toBe(true)
  })

  it('a server that sends one address behaves as before', () => {
    const bo = { email: 'Bo@Old.test' }
    expect(shownEmail(bo)).toBe('Bo@Old.test')
    expect(myEmails(bo)).toEqual(['bo@old.test'])
    expect(isMyEmail(bo, 'bo@old.test')).toBe(true)
    expect(amongEmails('bo@old.test', 'BO@old.test')).toBe(true)
    expect(myEmails(undefined)).toEqual([])
  })
})
