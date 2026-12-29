import Anthropic from '@anthropic-ai/sdk'
import { HotsauceError } from './errors.js'

/** What the app needs to say why Claude stopped answering (docs/PLAN-ai-limit-message.md). */
export interface ClaudeLimitDetails {
  reason: 'spending_limit' | 'no_credit'
  /** When a spending limit resets, so the app can show it in the member's own time zone. */
  resetsAt?: string
}

/**
 * Any failed Claude call as an `llm_error` a person can act on. The caller logs the original:
 * its text can name the account or carry part of the key, so it never goes in the message.
 */
export function claudeError(err: InstanceType<typeof Anthropic.APIError>): HotsauceError {
  const limit = limitOf(err)
  if (limit) return new HotsauceError('llm_error', limitMessage(limit), { details: limit })
  return new HotsauceError('llm_error', messageFor(err))
}

/** Whether an error says the account's spending limit or credit is used up. */
export function isClaudeLimit(err: unknown): err is HotsauceError {
  if (!(err instanceof HotsauceError) || err.code !== 'llm_error') return false
  const reason = (err.details as Partial<ClaudeLimitDetails> | undefined)?.reason
  return reason === 'spending_limit' || reason === 'no_credit'
}

/** Both limits arrive as a plain 400 (or a 402), told apart only by their wording. */
function limitOf(err: InstanceType<typeof Anthropic.APIError>): ClaudeLimitDetails | null {
  if (err.status !== 400 && err.status !== 402 && err.status !== 403 && err.status !== 429) {
    return null
  }
  if (/API usage limits/i.test(err.message)) {
    const at = /regain access on (\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2}) UTC/i.exec(err.message)
    const resets = at ? new Date(`${at[1]}T${at[2]}:00Z`) : null
    return {
      reason: 'spending_limit',
      ...(resets && !Number.isNaN(resets.getTime()) ? { resetsAt: resets.toISOString() } : {}),
    }
  }
  if (/credit balance is too low/i.test(err.message) || err.status === 402) {
    return { reason: 'no_credit' }
  }
  return null
}

function limitMessage(limit: ClaudeLimitDetails): string {
  if (limit.reason === 'no_credit') {
    return 'AI is out of credit. An admin can add some in the Claude Console.'
  }
  if (!limit.resetsAt) {
    return 'AI spending limit reached. An admin can raise it in the Claude Console.'
  }
  const when = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(limit.resetsAt))
  return `AI spending limit reached. It resets ${when} UTC, or an admin can raise it in the Claude Console.`
}

function messageFor(err: InstanceType<typeof Anthropic.APIError>): string {
  if (err instanceof Anthropic.RateLimitError) return 'Claude is busy right now; try again shortly'
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError
  ) {
    return 'Claude refused the Anthropic API key'
  }
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude"
  return `Claude request failed${err.status ? ` (${err.status})` : ''}`
}
