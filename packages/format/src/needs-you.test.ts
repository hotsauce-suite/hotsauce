import { describe, expect, it } from 'vitest'
import { forYouStanding, markForYou, parseForYouState, serializeForYouState } from './for-you.js'
import {
  dueDayStart,
  isMarkKey,
  isNeedsYouKey,
  NEEDS_YOU_UPDATES_KEY,
  needsYouKey,
} from './needs-you.js'

const AT = new Date('2026-12-11T10:00:00Z')

describe('Needs you keys (PLAN-needs-you R9)', () => {
  it('names each kind of thing it lists', () => {
    expect(needsYouKey('due', '01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe('due:01JABCDEFGHJKMNPQRSTVWXYZ0')
    expect(needsYouKey('sign', 'team', 'env-1')).toBe('sign:team:env-1')
    expect(needsYouKey('checkin', 'standup', '2026-12-11')).toBe('checkin:standup:2026-12-11')
    expect(needsYouKey('form', 'personal-ab.c@x', 'f1')).toBe('form:personal-ab.c@x:f1')
    for (const key of ['due:a', 'sign:team:e', 'checkin:c:2026-12-11', NEEDS_YOU_UPDATES_KEY]) {
      expect(isNeedsYouKey(key)).toBe(true)
      expect(isMarkKey(key)).toBe(true)
    }
  })

  it('never makes or accepts a path, an unknown kind or an empty part', () => {
    expect(() => needsYouKey('sign', '..', 'x')).toThrow()
    expect(() => needsYouKey('form', 'a/b', 'x')).toThrow()
    expect(() => needsYouKey('due')).toThrow()
    for (const key of [
      'due:',
      'due:../x',
      'sign:a:b:c',
      'nope:x',
      'sign:a/b',
      ':x',
      'updates:x',
      'updates',
    ]) {
      expect(isNeedsYouKey(key)).toBe(false)
    }
  })

  it('keeps a mention’s item id as its own key', () => {
    expect(isMarkKey('01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe(true)
    expect(isNeedsYouKey('01JABCDEFGHJKMNPQRSTVWXYZ0')).toBe(false)
  })

  it('round-trips its marks through For you’s file beside a mention’s', () => {
    let state = parseForYouState('')
    state = markForYou(state, 'due:t1', { action: 'later', until: '2026-12-12T14:00:00Z' }, AT)
    state = markForYou(state, NEEDS_YOU_UPDATES_KEY, { action: 'done' }, AT)
    state = markForYou(state, 'item-1', { action: 'seen' }, AT)
    const back = parseForYouState(serializeForYouState(state))
    expect(Object.keys(back.items).sort()).toEqual(['due:t1', 'item-1', 'updates:all'])
    expect(back.items['due:t1']?.later).toBe('2026-12-12T14:00:00.000Z')
    expect(back.items[NEEDS_YOU_UPDATES_KEY]?.done).toBe(AT.toISOString())
  })
})

describe('dueDayStart', () => {
  it('starts a due day where it starts first, with or without a time', () => {
    expect(dueDayStart('2026-12-11')).toBe('2026-12-10T10:00:00.000Z')
    expect(dueDayStart('2026-12-11T14:00')).toBe('2026-12-10T10:00:00.000Z')
  })

  it('keeps Later set at 8 AM in Sydney on the due day (R4)', () => {
    // 8 AM on Dec 11 in UTC+10 is 22:00Z on Dec 10.
    const laterAt = new Date('2026-12-10T22:00:00Z')
    let state = parseForYouState('')
    state = markForYou(state, 'due:t1', { action: 'later', until: '2026-12-11T23:00:00Z' }, laterAt)
    const standing = forYouStanding(state.items['due:t1'], dueDayStart('2026-12-11'), laterAt)
    expect(standing.shown).toBe(false)
  })
})

it('keeps a wait on an email with a plus (docs/PLAN-waiting.md R4)', () => {
  expect(needsYouKey('wait', 'item-1', 'sam+work@example.test')).toBe(
    'wait:item-1:sam+work@example.test',
  )
  expect(isMarkKey('wait:item-1:sam+work@example.test')).toBe(true)
  expect(() => needsYouKey('wait', 'item-1', 'a/b')).toThrow()
})
