/**
 * Claude 5.x models think by default (adaptive thinking), and thinking tokens count toward
 * max_tokens. A cap sized for a two-line answer can be used up by thinking, and the reply then
 * stops before any text. Requests to Claude never ask for less than this.
 */
export const MIN_MAX_TOKENS = 1_024

/** The effort levels Hotsauce asks for. Every model that takes `effort` takes these three. */
export type Effort = 'low' | 'medium' | 'high'

// Earliest version of each family that accepts output_config.effort (Opus 4.5, Sonnet 4.6,
// Haiku 5.5; every Fable and Mythos). Haiku 4.5, Sonnet 4.5 and older answer 400 to it.
// Written as major * 100 + minor, so 4.5 is 405 and a two-digit minor like 4.10 is 410.
const EFFORT_SINCE: Record<string, number> = {
  opus: 405,
  sonnet: 406,
  haiku: 505,
  fable: 0,
  mythos: 0,
}

/**
 * Whether a model id accepts `output_config.effort`. Model ids come from the environment, so
 * this reads the id (`claude-<family>-<major>[-<minor>][-<date>]`); anything it doesn't
 * recognise gets no effort setting, which every model accepts.
 */
export function acceptsEffort(model: string): boolean {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?=$|[-@])/.exec(model)
  if (!m) return false
  const since = EFFORT_SINCE[m[1] as string] ?? Number.POSITIVE_INFINITY
  return Number(m[2]) * 100 + Number(m[3] ?? 0) >= since
}

/** `{ output_config: { effort } }` when the model takes it, otherwise nothing. */
export function effortParams(
  model: string,
  effort: Effort | undefined,
): { output_config?: { effort: Effort } } {
  return effort && acceptsEffort(model) ? { output_config: { effort } } : {}
}
