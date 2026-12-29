import Anthropic from '@anthropic-ai/sdk'
import { estimateCostUsd } from '../../assistant/index.js'
import { type AssistantUsage, addUsage, NO_USAGE } from '../../assistant/model.js'
import type { AssistantStore } from '../../assistant/store.js'
import { openToolbox, type ToolboxDeps } from '../../assistant/toolbox.js'
import type { Principal } from '../../auth/index.js'
import { claudeError } from '../../claude-errors.js'
import { formatTranscript } from './context.js'
import type {
  LiveAssistCardKind,
  LiveAssistSource,
  LiveAssistStreamEvent,
  LiveAssistStreamInput,
} from './types.js'

const MAX_TURNS = 6
const MAX_TOKENS = 1400
const WEB_SEARCH_COST_USD = 0.01

export interface StreamAssistDeps {
  provider: 'fake' | 'anthropic' | 'none'
  apiKey?: string | undefined
  model: string
  toolboxDeps: ToolboxDeps
  store: Pick<AssistantStore, 'addUsage'>
  now?: () => Date
  /** Optional injected Anthropic client for tests. */
  client?: Pick<Anthropic, 'messages'> | undefined
}

const TOOL_LABELS: Record<string, string> = {
  search: 'Searching workspace…',
  read_file: 'Reading workspace file…',
  list_files: 'Checking workspace files…',
  list_tasks: 'Checking tasks…',
  list_meetings: 'Checking past meetings…',
  list_people: 'Checking people…',
  search_chat: 'Checking team chat…',
  read_chat: 'Reading team chat…',
  web_search: 'Searching the web…',
}

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? `Checking ${name.replace(/_/g, ' ')}…`
}

function buildSystemPrompt(
  workspaceInstructions: string,
  sessionContext: string,
  kind: LiveAssistCardKind,
  mode: LiveAssistStreamInput['mode'],
): string {
  const style =
    mode === 'dig_deeper'
      ? `Write a deeper follow-up (4-6 concise bullets plus any useful exact quotes, numbers, or talking points).`
      : kind === 'answer'
        ? `Format strictly for someone speaking live on a call:
- Start with ONE bold 1-2 sentence speakable answer right at the top.
- Follow with 2-3 short, scannable bullets with concrete facts, dates, or numbers.
- Cite workspace files with markdown links like [Doc title](<hearth:space/path.md>) when found, and web pages when searched.
- Keep it under 120 words unless essential.`
        : `Format strictly as a quick glanceable context card for someone on a live call:
- Start with ONE bold headline summarizing the key takeaway.
- Follow with 2-3 short, scannable bullets from workspace files or the web.
- Cite workspace files with markdown links like [Doc title](<hearth:space/path.md>) when found.
- Keep it under 100 words.`

  return [
    `You are Live assist, a private real-time meeting copilot inside Hotsauce.`,
    `You are strictly read-only: search the member's Hotsauce workspace and/or the live web to surface accurate, grounded information fast.`,
    `Never invent workspace facts. If neither the workspace nor the web has the answer, say so briefly in one line.`,
    style,
    workspaceInstructions ? `Workspace guide:\n${workspaceInstructions}` : '',
    `Current meeting context:\n${sessionContext}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

function resolveTask(input: LiveAssistStreamInput): {
  kind: LiveAssistCardKind
  topic: string
  userPrompt: string
  quote?: string | undefined
} {
  const transcript = formatTranscript(input.recentTranscript, 4500)
  if (input.mode === 'dig_deeper') {
    const topic = input.topic?.trim() || 'More detail'
    return {
      kind: input.kind ?? 'answer',
      topic,
      quote: input.quote,
      userPrompt: [
        `Dig deeper on: ${topic}`,
        input.previousAnswer ? `Previous short card:\n${input.previousAnswer}` : '',
        transcript ? `Recent meeting transcript:\n${transcript}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (input.mode === 'custom') {
    const q = input.prompt?.trim() || 'Summarize the relevant context for this conversation.'
    return {
      kind: input.kind ?? 'answer',
      topic: input.topic?.trim() || q.slice(0, 70),
      userPrompt: [
        `The member is asking privately during the call:\n${q}`,
        transcript ? `Recent meeting transcript:\n${transcript}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (input.mode === 'answer_last') {
    const others = [...input.recentTranscript].reverse()
    const target =
      others.find((t) => (input.singleMic || t.track === 'them') && t.text.includes('?')) ??
      others.find((t) => input.singleMic || t.track === 'them') ??
      others[0]
    const quote = target?.text.trim().slice(0, 200)
    const topic = quote ? quote.slice(0, 68) : 'Latest question'
    return {
      kind: 'answer',
      topic,
      quote,
      userPrompt: [
        `Draft a clear, speakable answer to the latest question or point raised in the meeting.`,
        quote ? `Latest point: "${quote}"` : '',
        transcript ? `Recent meeting transcript:\n${transcript}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  const kind = input.kind ?? 'context'
  const topic = input.topic?.trim() || (kind === 'answer' ? 'Drafted answer' : 'Relevant context')
  const prompt = input.prompt?.trim() || topic
  return {
    kind,
    topic,
    quote: input.quote,
    userPrompt: [
      kind === 'answer'
        ? `Draft a speakable answer for this question asked in the meeting:\n${prompt}`
        : `Surface the most relevant workspace and web context for:\n${prompt}`,
      input.quote ? `Transcript quote: "${input.quote}"` : '',
      transcript ? `Recent meeting transcript:\n${transcript}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}

/** Extracts workspace (`hearth:`) and web links from streamed markdown text plus web citations. */
export function extractSources(
  markdown: string,
  extra: readonly LiveAssistSource[] = [],
): LiveAssistSource[] {
  const seen = new Set<string>()
  const out: LiveAssistSource[] = []
  const add = (source: LiveAssistSource) => {
    const href = source.href.trim()
    if (!href || !/^(?:hearth:|https?:\/\/)/i.test(href) || seen.has(href)) return
    seen.add(href)
    out.push({ ...source, href, label: source.label.trim() || href })
  }
  for (const s of extra) add(s)

  const linkRe =
    /\[([^\]]+)\]\((?:<((?:hearth:|https?:\/\/)[^>]+)>|((?:hearth:|https?:\/\/)[^)\s]+))\)/g
  for (const match of markdown.matchAll(linkRe)) {
    const label = match[1] ?? ''
    const href = match[2] ?? match[3] ?? ''
    add({
      label,
      href,
      kind: href.startsWith('hearth:') ? 'workspace' : 'web',
    })
  }
  return out.slice(0, 6)
}

function extractWebSourcesFromBlocks(
  blocks: readonly Anthropic.ContentBlock[],
): LiveAssistSource[] {
  const sources: LiveAssistSource[] = []
  for (const block of blocks) {
    if (block.type === 'text' && Array.isArray(block.citations)) {
      for (const cite of block.citations) {
        if (cite.type === 'web_search_result_location' && cite.url) {
          sources.push({
            label: cite.title || cite.url,
            href: cite.url,
            kind: 'web',
          })
        }
      }
    } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const item of block.content) {
        if (item.type === 'web_search_result' && item.url) {
          sources.push({
            label: item.title || item.url,
            href: item.url,
            kind: 'web',
          })
        }
      }
    }
  }
  return sources
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'what',
  'when',
  'where',
  'which',
  'about',
  'have',
  'does',
  'will',
  'your',
  'they',
  'them',
  'into',
  'just',
  'like',
  'some',
  'pull',
  'relevant',
  'workspace',
  'context',
  'draft',
  'answer',
  'question',
  'meeting',
])

function pickSearchQuery(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w))
    .sort((a, b) => b.length - a.length)
  return words.slice(0, 2).join(' ')
}

/**
 * Streams a Live assist card (read-only workspace MCP tools + Anthropic built-in web search),
 * charging token and web-search usage to `AssistantStore` (docs/PLAN-live-assist.md R4).
 */
export async function streamLiveAssist(
  deps: StreamAssistDeps,
  principal: Principal,
  sessionContext: string,
  input: LiveAssistStreamInput,
  emit: (event: LiveAssistStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const task = resolveTask(input)
  emit({ type: 'meta', kind: task.kind, topic: task.topic, quote: task.quote })

  const toolbox = await openToolbox(deps.toolboxDeps, principal, { readOnly: true })
  try {
    if (deps.provider === 'fake') {
      await runFakeStream(toolbox, task, input.mode, emit)
      return
    }

    const client = deps.client ?? new Anthropic({ apiKey: deps.apiKey })
    const system = buildSystemPrompt(toolbox.instructions, sessionContext, task.kind, input.mode)
    // Prompt caching. The system prompt varies with the card's kind, mode and meeting context, so
    // the (sorted, byte-stable) workspace tools are what reliably repeat across cards: a breakpoint
    // on the last one lets every card in the meeting read them from cache. Top-level caching covers
    // turns 2+ within a card.
    const tools: Anthropic.ToolUnion[] = [
      ...toolbox.tools.map(
        (t, i, all): Anthropic.Tool => ({
          name: t.name,
          description: t.description ?? t.name,
          input_schema: t.input_schema as Anthropic.Tool.InputSchema,
          ...(i === all.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
        }),
      ),
      {
        type: 'web_search_20250305',
        name: 'web_search',
        max_uses: 3,
      },
    ]

    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: task.userPrompt }]
    let totalUsage: AssistantUsage = NO_USAGE
    let webSearches = 0
    let fullText = ''
    const webSources: LiveAssistSource[] = []

    try {
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        if (signal?.aborted) return
        const stream = client.messages.stream(
          {
            model: deps.model,
            max_tokens: MAX_TOKENS,
            cache_control: { type: 'ephemeral' },
            system,
            tools,
            messages,
          },
          signal ? { signal } : {},
        )
        stream.on('text', (delta) => {
          fullText += delta
          emit({ type: 'text', delta })
        })
        const message = await stream.finalMessage()
        const u = message.usage
        totalUsage = addUsage(totalUsage, {
          input: u.input_tokens,
          output: u.output_tokens,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        })
        webSearches += u.server_tool_use?.web_search_requests ?? 0
        webSources.push(...extractWebSourcesFromBlocks(message.content))

        const toolUses = message.content.filter(
          (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
        )
        const serverToolUses = message.content.filter((b) => b.type === 'server_tool_use')
        for (const st of serverToolUses) {
          emit({ type: 'tool', name: st.name, label: toolLabel(st.name) })
        }

        if (message.stop_reason !== 'tool_use' || toolUses.length === 0) {
          break
        }

        messages.push({ role: 'assistant', content: message.content })
        const results = await Promise.all(
          toolUses.map(async (use): Promise<Anthropic.ToolResultBlockParam> => {
            emit({ type: 'tool', name: use.name, label: toolLabel(use.name) })
            const outcome = await toolbox.call(use.name, use.input)
            return {
              type: 'tool_result',
              tool_use_id: use.id,
              content: outcome.text,
              is_error: outcome.isError,
            }
          }),
        )
        messages.push({ role: 'user', content: results })
      }
    } catch (err) {
      if (!(err instanceof Anthropic.APIError) || signal?.aborted) throw err
      console.error(`live assist ${deps.model} failed: ${err.status ?? 'no status'} ${err.message}`)
      throw claudeError(err)
    } finally {
      const costUsd = estimateCostUsd(deps.model, totalUsage) + webSearches * WEB_SEARCH_COST_USD
      if (totalUsage.input > 0 || totalUsage.output > 0 || webSearches > 0) {
        deps.store.addUsage(principal, totalUsage, costUsd, deps.now?.() ?? new Date())
      }
    }

    const sources = extractSources(fullText, webSources)
    if (sources.length > 0) emit({ type: 'sources', sources })
    const costUsd = estimateCostUsd(deps.model, totalUsage) + webSearches * WEB_SEARCH_COST_USD
    emit({ type: 'done', costUsd })
  } finally {
    await toolbox.close()
  }
}

async function runFakeStream(
  toolbox: Awaited<ReturnType<typeof openToolbox>>,
  task: ReturnType<typeof resolveTask>,
  mode: LiveAssistStreamInput['mode'],
  emit: (event: LiveAssistStreamEvent) => void,
): Promise<void> {
  const query = pickSearchQuery(task.userPrompt)
  const sources: LiveAssistSource[] = []
  let snippet = ''

  if (query && toolbox.tools.some((t) => t.name === 'search')) {
    emit({ type: 'tool', name: 'search', label: toolLabel('search') })
    const outcome = await toolbox.call('search', { query, limit: 3 })
    if (!outcome.isError && outcome.text.trim()) {
      const lines = outcome.text.split('\n').filter((l) => l.trim().length > 0)
      const firstHit = lines.find((l) => l.includes('hearth:') || l.includes('.md'))
      if (firstHit) {
        const hrefMatch = firstHit.match(/hearth:[^\s)>\]]+/)
        if (hrefMatch) {
          sources.push({
            label: hrefMatch[0].replace(/^hearth:[^/]+\//, ''),
            href: hrefMatch[0],
            kind: 'workspace',
          })
        }
        snippet = firstHit
          .replace(/[*_`#]+/g, '')
          .trim()
          .slice(0, 140)
      }
    }
  }

  const text =
    mode === 'dig_deeper'
      ? `**Deeper context on ${task.topic}**\n\n- Grounded in your workspace and meeting notes so far.\n- Key talking point: align on owner, timeline, and open risks before wrapping up.\n${snippet ? `- Related workspace note: ${snippet}` : '- No conflicting prior decisions were found in your workspace.'}`
      : task.kind === 'answer'
        ? `**Here is a concise way to answer "${task.topic}":**\n\n- ${snippet || 'Based on the current meeting context, confirm the key timeline and next milestone.'}\n- Offer to follow up with the full doc link right after the call.`
        : `**Relevant context: ${task.topic}**\n\n- ${snippet || 'Pulled from your current meeting context and workspace.'}\n- Keep this handy as the discussion continues.`

  for (const chunk of text.match(/\S+\s*/g) ?? [text]) {
    emit({ type: 'text', delta: chunk })
  }
  if (sources.length > 0) emit({ type: 'sources', sources })
  emit({ type: 'done', costUsd: 0 })
}
