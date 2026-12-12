import { describe, expect, it } from 'vitest'
import { toPrincipal } from '../auth/principal.js'
import { isMine } from '../tasks/service.js'
import { classifyGoogleEvent } from './calendar/google.js'
import { coverage, hasOthers, matchMeetEvent } from './calendar/views.js'
import { matchesAnyPerson } from './list.js'

// docs/PLAN-member-addresses.md A6: calendars and meeting notes name a member by whichever address
// the invite used. After a Workspace rename that is usually the new one.

const ada = toPrincipal(
  {
    userId: 'u',
    email: 'ada@old.test',
    shownEmail: 'ada@new.test',
    emails: ['ada@old.test', 'ada@new.test'],
    name: 'Ada',
  },
  [],
)
const ME = ['ada@old.test', 'ada@new.test']

const event = (attendees: string[]) => ({
  id: 'e1',
  title: 'Sync',
  start: '2026-12-12T15:00:00.000Z',
  end: '2026-12-12T15:30:00.000Z',
  attendees: attendees.map((email) => ({ email, name: null })),
  meetLink: null,
})

describe('meetings and calendars, with two addresses (A6)', () => {
  it('a note she attended under either address is hers', () => {
    expect(matchesAnyPerson({ attendees: ['Ada <ADA@new.test>', 'bo@new.test'] }, ME)).toBe(true)
    expect(matchesAnyPerson({ attendees: ['ada@old.test'] }, ME)).toBe(true)
    expect(matchesAnyPerson({ attendees: ['bo@new.test'] }, ME)).toBe(false)
    expect(matchesAnyPerson({ attendees: [] }, [])).toBe(false)
  })

  it('a focus block with only her (under either address) is not a meeting', () => {
    expect(hasOthers(event(['ada@new.test', 'ada@old.test']) as never, ME)).toBe(false)
    expect(hasOthers(event(['ada@new.test', 'bo@new.test']) as never, ME)).toBe(true)
    // One address still works as before.
    expect(hasOthers(event(['ada@old.test']) as never, 'ada@old.test')).toBe(false)
    const now = Date.parse('2026-12-12T15:10:00.000Z')
    expect(matchMeetEvent([event(['ada@new.test']) as never], '', ME, now).event).toBeNull()
    expect(coverage([event(['ada@new.test']) as never], new Map(), ME, now + 3_600_000)).toEqual([])
  })

  it('on a shared calendar, an invite to her new address counts as hers; a decline too', () => {
    const item = (email: string, responseStatus: string) => ({
      id: 'g1',
      status: 'confirmed',
      summary: 'Sync',
      start: { dateTime: '2026-12-12T15:00:00Z' },
      end: { dateTime: '2026-12-12T15:30:00Z' },
      attendees: [{ email, responseStatus }],
    })
    expect(classifyGoogleEvent(item('ada@new.test', 'accepted') as never, ME)).not.toBeNull()
    expect(classifyGoogleEvent(item('ada@new.test', 'declined') as never, ME)).toBeNull()
    expect(classifyGoogleEvent(item('bo@new.test', 'accepted') as never, ME)).toBeNull()
    expect(
      classifyGoogleEvent(item('ada@old.test', 'accepted') as never, 'ada@old.test'),
    ).not.toBeNull()
  })

  it('a team task assigned to, or made by, either of her addresses is hers', () => {
    const none = new Set<string>()
    expect(
      isMine({ space: 'team', assignee: 'ada@new.test', createdBy: 'bo@x.test' }, ada, none),
    ).toBe(true)
    expect(isMine({ space: 'team', assignee: null, createdBy: 'ada@new.test' }, ada, none)).toBe(
      true,
    )
    expect(
      isMine({ space: 'team', assignee: 'bo@x.test', createdBy: 'ada@new.test' }, ada, none),
    ).toBe(false)
  })
})
