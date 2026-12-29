import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { estimateCostUsd } from '../../assistant/index.js'
import type { AssistantUsage } from '../../assistant/model.js'
import type { AssistantStore } from '../../assistant/store.js'
import type { Principal } from '../../auth/index.js'
import { claudeError } from '../../claude-errors.js'
import { effortParams, MIN_MAX_TOKENS } from '../llm/effort.js'
import { formatTranscript } from './context.js'
import type { LiveAssistDetectInput, LiveAssistDetectResult, LiveAssistTurn } from './types.js'

const DetectResponseSchema = z.object({
  trigger: z.boolean(),
  kind: z.enum(['answer', 'context']).optional(),
  topic: z.string().max(120).optional(),
  prompt: z.string().max(400).optional(),
  quote: z.string().max(240).optional(),
  turn: z.number().int().positive().optional(),
})

export interface DetectDeps {
  provider: 'fake' | 'anthropic' | 'none'
  apiKey?: string | undefined
  model: string
  store: Pick<AssistantStore, 'addUsage'>
  now?: () => Date
  /** Optional injected client for tests. */
  client?: Pick<Anthropic, 'messages'> | undefined
}

const DETECT_SYSTEM = `You are a quiet background listener for a live meeting assistant.
Read the meeting context and the latest transcript turns, and decide whether the assistant should surface ONE concise card right now.

Return ONLY valid JSON matching:
{"trigger":false}
OR
{"trigger":true,"kind":"answer"|"context","topic":"short 3-6 word label","prompt":"focused question or lookup query","turn":1,"quote":"short exact quote from the transcript"}

Rules:
- Set "turn" to the bracketed number of the triggering transcript turn. For answers, quote the question verbatim from that same turn.
- Be selective. Return {"trigger":false} for small talk, greetings, filler, acknowledgments, or anything already listed under Covered topics.
- "answer": someone asked a concrete question that the member needs to answer (about a project, date, number, past decision, customer, product, technical detail, or external fact).
  - When speaker separation is enabled (not single-mic), ONLY trigger "answer" when an "(other)" speaker asks a question. Never draft an answer to a question the "(you)" speaker asked.
  - When single-mic is true, any speaker's question may trigger "answer".
- "context": ANY speaker mentioned a specific project, document, person, past meeting, open commitment, company, or external claim where pulling quick workspace or web context would help the member right now.
- Keep "topic" short (3-6 words) so future checks can deduplicate it.
- Output raw JSON only, no markdown fences or extra prose.`

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const raw = fenced ? (fenced[1] ?? '').trim() : trimmed
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
}

/** Deterministic stand-in for dev, demo and automated tests (no external API call). */
export function fakeDetectOpportunity(input: LiveAssistDetectInput): LiveAssistDetectResult {
  const covered = new Set(input.coveredTopics.map((t) => t.trim().toLowerCase()))
  const turns = [...input.recentTranscript].reverse()

  const questionTurn = turns.find((t) => {
    if (!input.singleMic && t.track !== 'them') return false
    const text = t.text.trim()
    return text.length >= 12 && text.includes('?')
  })
  if (questionTurn) {
    const topic = summarizeTopic(questionTurn.text)
    if (!covered.has(topic.toLowerCase())) {
      return {
        trigger: true,
        kind: 'answer',
        topic,
        prompt: questionTurn.text.trim(),
        quote: questionTurn.text.trim().slice(0, 200),
      }
    }
  }

  const contextTurn = turns.find((t) => looksLikeContextMention(t))
  if (contextTurn) {
    const topic = summarizeTopic(contextTurn.text)
    if (!covered.has(topic.toLowerCase())) {
      return {
        trigger: true,
        kind: 'context',
        topic,
        prompt: `Pull relevant workspace and web context for: ${contextTurn.text.trim()}`,
        quote: contextTurn.text.trim().slice(0, 200),
      }
    }
  }

  return { trigger: false }
}

const CONTEXT_CUES =
  /\b(roadmap|launch|budget|pricing|contract|timeline|milestone|proposal|spec|doc|deck|customer|q[1-4]|deadline|renewal)\b/i

function looksLikeContextMention(turn: LiveAssistTurn): boolean {
  const text = turn.text.trim()
  return text.length >= 16 && CONTEXT_CUES.test(text)
}

function summarizeTopic(text: string): string {
  const cleaned = text
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = cleaned.split(' ').slice(0, 6)
  return words.join(' ') || 'Live meeting topic'
}

/**
 * Fast, low-cost gatekeeper (Haiku) that decides whether the latest transcript turns merit a
 * Live assist card (docs/PLAN-live-assist.md R3).
 */
export async function detectLiveAssistOpportunity(
  deps: DetectDeps,
  principal: Principal,
  sessionContext: string,
  input: LiveAssistDetectInput,
  signal?: AbortSignal,
): Promise<LiveAssistDetectResult> {
  if (input.recentTranscript.length === 0) return { trigger: false }

  if (deps.provider === 'fake') {
    return fakeDetectOpportunity(input)
  }

  const client = deps.client ?? new Anthropic({ apiKey: deps.apiKey })
  const covered = input.coveredTopics.length > 0 ? input.coveredTopics.join('\n- ') : '(none yet)'
  const userContent = [
    `Single-mic recording (no speaker separation): ${input.singleMic ? 'yes' : 'no'}`,
    `Meeting context:\n${sessionContext}`,
    `Covered topics (do NOT repeat):\n- ${covered}`,
    `Recent transcript:\n${formatTranscript(input.recentTranscript, 3200, true)}`,
  ].join('\n\n')

  const message = await client.messages
    .create(
      {
        model: deps.model,
        // A one-line JSON verdict; the rest is room for thinking, which counts toward the cap.
        max_tokens: MIN_MAX_TOKENS,
        system: DETECT_SYSTEM,
        messages: [{ role: 'user', content: userContent }],
        ...effortParams(deps.model, 'low'),
      },
      { timeout: 12_000, maxRetries: 0, ...(signal ? { signal } : {}) },
    )
    .catch((err) => {
      if (!(err instanceof Anthropic.APIError) || signal?.aborted) throw err
      console.error(`live assist ${deps.model} failed: ${err.status ?? 'no status'} ${err.message}`)
      throw claudeError(err)
    })

  const u = message.usage
  const usage: AssistantUsage = {
    input: u.input_tokens,
    output: u.output_tokens,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  }
  deps.store.addUsage(
    principal,
    usage,
    estimateCostUsd(deps.model, usage),
    deps.now?.() ?? new Date(),
  )

  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
  if (message.stop_reason === 'max_tokens' && text.trim() === '') {
    console.warn(
      `live assist ${deps.model} stopped at max_tokens (${MIN_MAX_TOKENS}) before any text`,
    )
  }
  const parsed = DetectResponseSchema.safeParse(parseJsonObject(text))
  if (!parsed.success || !parsed.data.trigger || !parsed.data.kind || !parsed.data.prompt) {
    return { trigger: false }
  }

  // A greeting from the other track does not make the member's own question eligible.
  if (parsed.data.kind === 'answer' && !input.singleMic) {
    const turn = input.recentTranscript[(parsed.data.turn ?? 0) - 1]
    const quote = parsed.data.quote?.trim()
    if (turn?.track !== 'them' || !quote || !turn.text.includes(quote)) return { trigger: false }
  }

  const topic = (parsed.data.topic ?? summarizeTopic(parsed.data.prompt)).trim()
  if (input.coveredTopics.some((t) => t.trim().toLowerCase() === topic.toLowerCase())) {
    return { trigger: false }
  }

  return {
    trigger: true,
    kind: parsed.data.kind,
    topic,
    prompt: parsed.data.prompt.trim(),
    quote: parsed.data.quote?.trim(),
  }
}
