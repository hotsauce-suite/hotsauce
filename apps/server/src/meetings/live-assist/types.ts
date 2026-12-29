export type LiveAssistCardKind = 'answer' | 'context'

export type LiveAssistMode = 'auto' | 'answer_last' | 'custom' | 'dig_deeper'

export interface LiveAssistTurn {
  track: 'me' | 'them'
  speaker: string
  text: string
}

export interface LiveAssistSource {
  label: string
  href: string
  kind: 'workspace' | 'web'
}

export interface LiveAssistDetectInput {
  recentTranscript: LiveAssistTurn[]
  coveredTopics: string[]
  singleMic: boolean
}

export interface LiveAssistDetectResult {
  trigger: boolean
  kind?: LiveAssistCardKind | undefined
  topic?: string | undefined
  prompt?: string | undefined
  quote?: string | undefined
}

export interface LiveAssistStreamInput {
  mode: LiveAssistMode
  kind?: LiveAssistCardKind | undefined
  topic?: string | undefined
  prompt?: string | undefined
  quote?: string | undefined
  previousAnswer?: string | undefined
  recentTranscript: LiveAssistTurn[]
  singleMic?: boolean | undefined
}

export type LiveAssistStreamEvent =
  | { type: 'meta'; kind: LiveAssistCardKind; topic: string; quote?: string | undefined }
  | { type: 'tool'; name: string; label: string }
  | { type: 'text'; delta: string }
  | { type: 'sources'; sources: LiveAssistSource[] }
  | { type: 'done'; costUsd?: number | undefined }
  | { type: 'error'; message: string; details?: unknown }
