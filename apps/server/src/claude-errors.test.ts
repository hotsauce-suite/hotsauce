import Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { claudeError, isClaudeLimit } from './claude-errors.js'
import { DEFAULT_STATUS, HotsauceError } from './errors.js'

const headers = new Headers()
const refused = (status: number, message: string) =>
  Anthropic.APIError.generate(
    status,
    { type: 'error', error: { type: 'invalid_request_error', message } },
    undefined,
    headers,
  ) as InstanceType<typeof Anthropic.APIError>

// docs/PLAN-ai-limit-message.md
describe('claudeError', () => {
  it('L1: names a reached spending limit and when it resets', () => {
    const err = claudeError(
      refused(
        400,
        'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
      ),
    )
    expect(err).toMatchObject({
      code: 'llm_error',
      details: { reason: 'spending_limit', resetsAt: '2027-01-01T00:00:00.000Z' },
    })
    expect(err.message).toMatch(/^AI spending limit reached\. It resets Jan 1, 12:00 AM UTC/)
    expect(isClaudeLimit(err)).toBe(true)
  })

  it('L1: still names the limit when the reset time is missing', () => {
    const err = claudeError(refused(400, 'You have reached your specified API usage limits.'))
    expect(err.details).toEqual({ reason: 'spending_limit' })
    expect(err.message).toMatch(/spending limit reached\. An admin/)
  })

  it('L2: names an account with no credit left', () => {
    for (const e of [
      refused(400, 'Your credit balance is too low to access the Anthropic API.'),
      refused(402, 'billing'),
    ]) {
      const err = claudeError(e)
      expect(err.details).toEqual({ reason: 'no_credit' })
      expect(err.message).toMatch(/out of credit/)
      expect(isClaudeLimit(err)).toBe(true)
    }
  })

  it('keeps any other refusal short, without the provider’s own words', () => {
    const err = claudeError(refused(400, 'messages.0: account acme-inc is not allowed'))
    expect(err.message).toBe('Claude request failed (400)')
    expect(err.details).toBeUndefined()
    expect(isClaudeLimit(err)).toBe(false)
    expect(claudeError(refused(429, 'rate limited')).message).toMatch(/busy/)
  })
})

describe('error statuses', () => {
  it('L4: never 502 or 504, whose body a CDN replaces with its own page', () => {
    for (const [code, status] of Object.entries(DEFAULT_STATUS)) {
      expect([502, 504], code).not.toContain(status)
    }
    for (const status of [502, 504]) {
      expect(new HotsauceError('llm_error', 'x', { status }).status).toBe(503)
    }
  })
})
