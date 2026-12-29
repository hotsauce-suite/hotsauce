import Anthropic from '@anthropic-ai/sdk'
import { claudeError } from '../../src/claude-errors.js'

/** What the model throws once the Anthropic account has reached its monthly spending limit. */
export function spendingLimit() {
  const message =
    'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.'
  return claudeError(
    Anthropic.APIError.generate(
      400,
      { type: 'error', error: { type: 'invalid_request_error', message } },
      undefined,
      new Headers(),
    ) as InstanceType<typeof Anthropic.APIError>,
  )
}
