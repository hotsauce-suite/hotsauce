import type { Effort } from './effort.js'

export interface LLMMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface LLMRequest {
  model: string
  system: string
  messages: LLMMessage[]
  /** Room for the answer. The Anthropic adapter never sends less than MIN_MAX_TOKENS. */
  maxTokens?: number
  /**
   * How hard the model thinks. 'low' suits classifiers and short rewrites. Sent only to models
   * that accept it; leave it out for the model's default.
   */
  effort?: Effort
  /** Optional cancellation signal for bounding or aborting in-flight model calls. */
  signal?: AbortSignal
}

export interface LLMUsage {
  input: number
  output: number
}

export interface LLM {
  complete(req: LLMRequest): Promise<{ text: string; usage: LLMUsage }>
}
