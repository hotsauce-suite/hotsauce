import { recipeDraft } from '@hotsauce/format'
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react'
import Markdown, { type Components, defaultUrlTransform } from 'react-markdown'
import { Link, useLocation } from 'react-router'
import remarkGfm from 'remark-gfm'
import {
  type AssistantEvent,
  type AssistantInfo,
  askAssistant,
  assistantApi,
  type ConversationSummary,
  type DisplayMessage,
  newConversationId,
  type PageContext,
  type ToolView,
} from '../../api/assistant'
import type { Recipe } from '../../api/recipes'
import { formatSpec } from '../../keyboard/keys'
import type { LiveDictationState } from '../../lib/dictationStream'
import { fileUrl } from '../../lib/paths'
import { insertDictation, useKeepWords } from '../../lib/smartSpacing'
import { DictateButton } from '../DictateButton'
import { Icon } from '../Icon'
import { type LiveAnchor, LiveDictateField } from '../LiveDictateField'
import { RecipeChips } from '../recipes/RecipeChips'
import { RecipeEditor, RecipesView } from '../recipes/RecipesView'
import { RecipeSlashList, useRecipeSlash } from '../recipes/slash'
import { useRecipes } from '../recipes/store'
import { currentScreen } from './screen'
import { takeDraft, takePrompt, useAssistantState } from './state'
import { hotsauceTarget, toolLine } from './tools'

const urlTransform = (url: string) => (url.startsWith('hearth:') ? url : defaultUrlTransform(url))

const components: Components = {
  img: () => null,
  a: ({ href = '', children }) => {
    const target = hotsauceTarget(href)
    if (target) return <Link to={fileUrl(target.space, target.path)}>{children}</Link>
    // A screen of the app, as the UI guide links them ("[Trash](/notes/trash)").
    if (/^\/(?![/\\])/.test(href)) return <Link to={href}>{children}</Link>
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  },
}

const zone = (): { tz?: string } => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return tz ? { tz } : {}
  } catch {
    return {}
  }
}

/** Applies one streamed event to the answer being written (a new object, for React). */
function apply(answer: DisplayMessage, event: AssistantEvent): DisplayMessage {
  const tools = [...(answer.tools ?? [])]
  switch (event.type) {
    case 'text':
      return { ...answer, text: answer.text + event.delta }
    case 'tool':
      tools.push({
        id: event.id,
        name: event.name,
        kind: event.kind,
        input: event.input,
        status: 'running',
      })
      return { ...answer, tools }
    case 'confirm':
      return {
        ...answer,
        tools: tools.map((t) => (t.id === event.id ? { ...t, status: 'waiting' } : t)),
      }
    case 'tool_result':
      return {
        ...answer,
        tools: tools.map((t) =>
          t.id !== event.id || t.status === 'waiting'
            ? t
            : {
                ...t,
                status: event.isError ? 'error' : 'done',
                ...(event.undo ? { undo: event.undo } : {}),
              },
        ),
      }
    case 'error':
      return { ...answer, text: answer.text ? `${answer.text}\n\n${event.message}` : event.message }
    default:
      return answer
  }
}

/**
 * The assistant panel (docs/PLAN-assistant.md): one conversation at a time, its history, the
 * page the member has open as a removable chip, tool activity with Undo and Confirm.
 */
export default function AssistantPanel({
  open,
  page,
  onClose,
}: {
  open: boolean
  page: PageContext | null
  onClose: () => void
}) {
  const { seq } = useAssistantState()
  const { pathname } = useLocation()
  const [info, setInfo] = useState<AssistantInfo | null>(null)
  const [view, setView] = useState<'chat' | 'history' | 'recipes' | 'editor'>('chat')
  // What the recipe editor opens on: a recipe to change, or a question to save as a new one.
  const [editing, setEditing] = useState<{
    recipe: Recipe | null
    prompt: string
    /** Where Cancel goes back to. */
    from: 'chat' | 'recipes'
  }>({ recipe: null, prompt: '', from: 'recipes' })
  const recipes = useRecipes()
  const [conversationId, setConversationId] = useState(newConversationId)
  const [messages, setMessages] = useState<DisplayMessage[]>([])
  const [history, setHistory] = useState<ConversationSummary[] | null>(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [live, setLive] = useState<LiveDictationState | null>(null)
  const [anchor, setAnchor] = useState<LiveAnchor | null>(null)
  const [attach, setAttach] = useState(true)
  const keepWords = useKeepWords(open)
  const abort = useRef<AbortController | null>(null)
  // Bumped when the panel switches conversation, so a stopped answer's late events are dropped.
  const generation = useRef(0)
  const [pendingTool, setPendingTool] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const pageKey = page ? `${page.space}/${page.path}` : ''

  useEffect(() => {
    assistantApi.info().then(setInfo, () => setInfo({ name: 'Ask', configured: true }))
  }, [])

  // A new page brings its chip back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the page only.
  useEffect(() => setAttach(true), [pageKey])

  useEffect(() => {
    if (open && view === 'chat') inputRef.current?.focus()
  }, [open, view])

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls as the answer grows.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  const context = attach && page ? page : undefined

  const send = useCallback(
    async (text: string, opts: { fresh?: boolean } = {}) => {
      const question = text.trim()
      if (question === '' || busy) return
      const id = opts.fresh ? newConversationId() : conversationId
      if (opts.fresh) setConversationId(id)
      const now = new Date().toISOString()
      const user: DisplayMessage = {
        role: 'user',
        text: question,
        at: now,
        ...(context ? { context } : {}),
      }
      const answer: DisplayMessage = { role: 'assistant', text: '', tools: [], at: now }
      setMessages((prev) => [...(opts.fresh ? [] : prev), user, answer])
      setInput('')
      setNotice(null)
      setView('chat')
      setBusy(true)
      const controller = new AbortController()
      abort.current = controller
      const mine = ++generation.current
      const update = (fn: (m: DisplayMessage) => DisplayMessage) =>
        setMessages((prev) => {
          const last = prev.at(-1)
          if (generation.current !== mine || !last) return prev
          return [...prev.slice(0, -1), fn(last)]
        })
      try {
        await askAssistant(
          id,
          {
            text: question,
            ...(context ? { context } : {}),
            ...zone(),
            screen: currentScreen(pathname),
          },
          (event) => update((m) => apply(m, event)),
          controller.signal,
        )
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Something went wrong; try again.'
        update((m) => ({ ...m, text: m.text ? `${m.text}\n\n${message}` : message }))
      } finally {
        if (controller.signal.aborted) update((m) => ({ ...m, text: m.text || 'Stopped.' }))
        abort.current = null
        setBusy(false)
        setHistory(null)
      }
    },
    [busy, conversationId, context, pathname],
  )

  // A question handed over by openAssistant(prompt) starts a new conversation; words handed over
  // to finish (a recipe ending in "…") go in the box of a new one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a prompt is handed over.
  useEffect(() => {
    if (!open) return
    const prompt = takePrompt()
    if (prompt) {
      // Mid-answer, a new question would be dropped: leave it in the box to send next.
      if (busy) setInput(prompt)
      else void send(prompt, { fresh: true })
      return
    }
    const draft = takeDraft()
    if (draft) {
      newChat()
      setInput(draft)
      requestAnimationFrame(() => {
        const box = inputRef.current
        box?.focus()
        box?.setSelectionRange(draft.length, draft.length)
      })
    }
  }, [open, seq])

  /** A recipe picked inside the panel: asked in this conversation, or put in the box to finish. */
  const pickRecipe = (recipe: Recipe) => {
    setView('chat')
    // Mid-answer, a recipe can't be sent yet: leave its question in the box to send next.
    if (busy && !recipe.fill) {
      setInput(recipe.prompt)
      return
    }
    if (recipe.fill) {
      const draft = recipeDraft(recipe.prompt)
      setInput(draft)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.setSelectionRange(draft.length, draft.length)
      })
    } else void send(recipe.prompt)
  }

  const slash = useRecipeSlash(input, recipes, (recipe) => {
    setInput('')
    pickRecipe(recipe)
  })

  const editRecipe = (recipe: Recipe | null, prompt = '', from: 'chat' | 'recipes' = 'recipes') => {
    setEditing({ recipe, prompt, from })
    setView('editor')
  }

  const newChat = () => {
    generation.current++
    abort.current?.abort()
    setConversationId(newConversationId())
    setMessages([])
    setNotice(null)
    setView('chat')
  }

  const showHistory = () => {
    setView('history')
    assistantApi.list().then(
      (r) => setHistory(r.conversations),
      () => setHistory([]),
    )
  }

  const openConversation = async (id: string) => {
    generation.current++
    abort.current?.abort()
    try {
      const conv = await assistantApi.get(id)
      setConversationId(conv.id)
      setMessages(conv.display)
      setView('chat')
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not open that conversation')
    }
  }

  const removeConversation = async (id: string) => {
    try {
      await assistantApi.remove(id)
    } catch (err) {
      // Left in the list, so it doesn't vanish now and come back later.
      setNotice(
        err instanceof Error ? err.message : 'Couldn’t delete that conversation. Try again.',
      )
      return
    }
    setHistory((h) => h?.filter((c) => c.id !== id) ?? null)
    if (id === conversationId) newChat()
  }

  const setTool = (toolId: string, patch: Partial<ToolView>) =>
    setMessages((prev) =>
      prev.map((m) =>
        m.tools?.some((t) => t.id === toolId)
          ? { ...m, tools: m.tools.map((t) => (t.id === toolId ? { ...t, ...patch } : t)) }
          : m,
      ),
    )

  const confirm = async (tool: ToolView) => {
    if (pendingTool) return
    setPendingTool(tool.id)
    try {
      const result = await assistantApi.confirm(conversationId, tool.id)
      setTool(tool.id, { status: result.isError ? 'error' : 'confirmed' })
      if (result.isError) setNotice(result.text)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'That didn’t work')
    } finally {
      setPendingTool(null)
    }
  }

  const undo = async (tool: ToolView) => {
    if (!tool.undo || pendingTool) return
    setPendingTool(tool.id)
    try {
      await assistantApi.undo(tool.undo)
      setTool(tool.id, { status: 'undone' })
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Couldn’t undo that')
    } finally {
      setPendingTool(null)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slash.onKeyDown(event)) return
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send(input)
    }
  }

  const name = info?.name ?? 'Ask'

  return (
    <aside
      aria-label={name}
      data-testid="assistant-panel"
      hidden={!open}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
      className="fixed inset-0 z-40 flex flex-col bg-paper-raised pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:inset-y-0 md:right-0 md:left-auto md:w-[min(28rem,100vw)] md:border-l md:border-ash md:pl-0 md:shadow-float"
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-ash/70 px-3">
        <Icon name="sparkle" className="size-4 text-ink-soft" />
        <h2 className="ml-1 flex-1 truncate font-display text-base font-semibold text-ink">
          {name}
        </h2>
        <button
          type="button"
          aria-label="Recipes"
          title="Recipes"
          data-testid="assistant-recipes"
          aria-pressed={view === 'recipes'}
          onClick={() => setView(view === 'recipes' ? 'chat' : 'recipes')}
          className="flex size-8 items-center justify-center rounded-lg text-ink-soft hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="book" />
        </button>
        <button
          type="button"
          aria-label="Past conversations"
          title="Past conversations"
          onClick={view === 'history' ? () => setView('chat') : showHistory}
          className="flex size-8 items-center justify-center rounded-lg text-ink-soft hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="history" />
        </button>
        <button
          type="button"
          aria-label="New conversation"
          title="New conversation"
          onClick={newChat}
          className="flex size-8 items-center justify-center rounded-lg text-ink-soft hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          aria-label={`Close ${name}`}
          title={`Close (${formatSpec('mod+j').join('')})`}
          onClick={onClose}
          className="flex size-8 items-center justify-center rounded-lg text-ink-soft hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="close" />
        </button>
      </header>

      {view === 'recipes' ? (
        <RecipesView onRun={pickRecipe} onEdit={(r) => editRecipe(r)} />
      ) : view === 'editor' ? (
        <RecipeEditor
          recipe={editing.recipe}
          prompt={editing.prompt}
          onDone={(saved) => setView(saved ? 'recipes' : editing.from)}
        />
      ) : view === 'history' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="assistant-history">
          <h3 className="px-1 pb-2 text-sm font-semibold text-ink-soft">Past conversations</h3>
          {history === null ? (
            <p className="px-1 text-sm text-ink-faint">Loading…</p>
          ) : history.length === 0 ? (
            <p className="px-1 text-sm text-ink-faint">
              Nothing yet. Your conversations are kept here, visible only to you.
            </p>
          ) : (
            <ul className="space-y-0.5">
              {history.map((c) => (
                <li key={c.id} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void openConversation(c.id)}
                    className="flex-1 truncate rounded-lg px-2 py-1.5 text-left text-sm text-ink hover:bg-paper-sunk"
                  >
                    {c.title}
                    <span className="ml-2 text-xs text-ink-faint">
                      {new Date(c.updatedAt).toLocaleDateString()}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete “${c.title}”`}
                    onClick={() => void removeConversation(c.id)}
                    className="flex size-7 items-center justify-center rounded-lg text-ink-faint opacity-60 hover:bg-paper-sunk hover:text-ink group-hover:opacity-100"
                  >
                    <Icon name="trash" className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
          data-testid="assistant-messages"
          aria-live="polite"
          aria-busy={busy}
        >
          {messages.length === 0 ? (
            <>
              <Empty name={name} configured={info?.configured !== false} />
              {info?.configured !== false && recipes && recipes.length > 0 ? (
                <div className="mt-4">
                  <h3 className="mb-1.5 text-xs font-semibold text-ink-faint">Recipes</h3>
                  <RecipeChips recipes={recipes} onPick={pickRecipe} />
                </div>
              ) : null}
            </>
          ) : (
            messages.map((m, i) =>
              m.role === 'user' ? (
                <div key={`${m.role}-${m.at}`} className="mb-3 flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-xl bg-paper-sunk px-3 py-2 text-sm text-ink">
                    {m.text}
                    {m.context ? (
                      <div className="mt-1 text-xs text-ink-faint">About: {m.context.title}</div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    data-testid="save-as-recipe"
                    aria-label="Save as recipe"
                    title="Save as recipe"
                    onClick={() => editRecipe(null, m.text, 'chat')}
                    className="ml-1 flex size-7 shrink-0 items-center justify-center self-center rounded-lg text-ink-faint opacity-60 hover:bg-paper-sunk hover:text-ink hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Icon name="book" className="size-3.5" />
                  </button>
                </div>
              ) : (
                <div key={`${m.role}-${m.at}`} className="mb-4" data-testid="assistant-answer">
                  {m.tools && m.tools.length > 0 ? (
                    <ToolActivity tools={m.tools}>
                      {m.tools.map((t) => (
                        <ToolRow
                          key={t.id}
                          tool={t}
                          disabled={busy || pendingTool !== null}
                          onConfirm={confirm}
                          onUndo={undo}
                        />
                      ))}
                    </ToolActivity>
                  ) : null}
                  {m.text ? (
                    <div className="assistant-answer text-sm leading-relaxed text-ink">
                      <Markdown
                        remarkPlugins={[remarkGfm]}
                        components={components}
                        urlTransform={urlTransform}
                      >
                        {m.text}
                      </Markdown>
                    </div>
                  ) : busy && i === messages.length - 1 ? (
                    <p className="text-sm text-ink-faint">Thinking…</p>
                  ) : null}
                </div>
              ),
            )
          )}
          <div ref={endRef} />
        </div>
      )}

      <footer className="shrink-0 border-t border-ash/70 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {notice ? (
          <p role="alert" className="mb-2 text-xs text-ink-soft">
            {notice}
          </p>
        ) : null}
        {page && attach ? (
          <div className="mb-2 flex">
            <span
              data-testid="assistant-context"
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-ash bg-paper px-2 py-0.5 text-xs text-ink-soft"
            >
              <Icon name="file" className="size-3 shrink-0" />
              <span className="truncate">{page.title}</span>
              <button
                type="button"
                aria-label="Don't include this page"
                onClick={() => setAttach(false)}
                className="ml-0.5 text-ink-faint hover:text-ink"
              >
                <Icon name="close" className="size-3" />
              </button>
            </span>
          </div>
        ) : null}
        <div className="relative flex items-end gap-2">
          <RecipeSlashList slash={slash} id="assistant-recipe-slash" />
          <LiveDictateField
            value={input}
            live={live}
            anchor={anchor}
            keepWords={keepWords}
            textareaRef={inputRef}
            className="min-w-0 flex-1"
            overlayClassName="rounded-lg px-3 py-2 text-sm"
          >
            <textarea
              ref={inputRef}
              data-testid="assistant-input"
              aria-label={`Message ${name}`}
              aria-controls={slash.open ? 'assistant-recipe-slash' : undefined}
              aria-activedescendant={
                slash.open ? `assistant-recipe-slash-${slash.active}` : undefined
              }
              value={input}
              rows={2}
              placeholder={
                page && attach
                  ? 'Ask about this page, or type / for a recipe…'
                  : 'Ask anything, or type / for a recipe…'
              }
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              className="block min-h-[2.75rem] w-full resize-none rounded-lg border border-ash bg-paper px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ink-faint focus:outline-none"
            />
          </LiveDictateField>
          <DictateButton
            variant="icon"
            testId="assistant-dictate"
            glow={inputRef}
            disabled={busy}
            active={open}
            onNotice={setNotice}
            onStart={() => {
              const el = inputRef.current
              setAnchor({
                start: el ? el.selectionStart : input.length,
                end: el ? el.selectionEnd : input.length,
              })
            }}
            onLive={setLive}
            onText={(words) => {
              const el = inputRef.current
              const now = el ? el.value : input
              const at = el ? el.selectionStart : now.length
              const end = el ? el.selectionEnd : now.length
              const next = insertDictation(now, at, end, words, keepWords)
              setInput(next.value)
              requestAnimationFrame(() => {
                el?.focus()
                el?.setSelectionRange(next.cursor, next.cursor)
              })
            }}
            onError={setNotice}
          />
          {busy ? (
            <button
              type="button"
              onClick={() => abort.current?.abort()}
              className="h-9 rounded-lg border border-ash px-3 text-sm text-ink hover:bg-paper-sunk"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              data-testid="assistant-send"
              disabled={input.trim() === ''}
              onClick={() => void send(input)}
              className="h-9 rounded-lg bg-ink px-3 text-sm font-medium text-paper disabled:opacity-40"
            >
              Ask
            </button>
          )}
        </div>
      </footer>
    </aside>
  )
}

function Empty({ name, configured }: { name: string; configured: boolean }) {
  if (!configured) {
    return (
      <div className="pt-8 text-center text-sm text-ink-soft" data-testid="assistant-unconfigured">
        <p className="font-medium text-ink">{name} needs an Anthropic API key.</p>
        <p className="mt-1">An admin can add one in Settings → AI.</p>
      </div>
    )
  }
  return (
    <div className="pt-6 text-sm text-ink-soft">
      <p className="font-medium text-ink">Ask about anything in your workspace.</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>What did we decide about pricing last week?</li>
        <li>Summarize this page and turn the next steps into tasks.</li>
        <li>Draft a doc from my last meeting’s notes.</li>
      </ul>
      <p className="mt-3 text-xs text-ink-faint">
        It sees what you can see. Edits can be undone; deleting or moving files waits for you to
        confirm.{' '}
        <span className="hidden md:inline">
          {formatSpec('mod+j').join('')} opens and closes this panel.
        </span>
      </p>
    </div>
  )
}

function ToolActivity({ tools, children }: { tools: ToolView[]; children: React.ReactNode }) {
  const rows = <ul className="mb-2 space-y-1">{children}</ul>
  if (
    tools.length < 2 ||
    !tools.every(
      (t) => t.status === 'done' && !t.undo && (t.kind === 'read' || t.name === 'get_agent_brief'),
    )
  )
    return rows
  return (
    <details className="mb-2 text-xs text-ink-soft">
      <summary className="cursor-pointer hover:text-ink">{tools.length} lookups</summary>
      {rows}
    </details>
  )
}

function ToolRow({
  tool,
  disabled,
  onConfirm,
  onUndo,
}: {
  tool: ToolView
  disabled: boolean
  onConfirm: (t: ToolView) => void
  onUndo: (t: ToolView) => void
}) {
  const line = toolLine(tool)
  const mark =
    tool.status === 'running'
      ? '…'
      : tool.status === 'error'
        ? 'didn’t work'
        : tool.status === 'undone'
          ? 'undone'
          : tool.status === 'confirmed'
            ? 'done'
            : null
  return (
    <li data-testid="assistant-tool" data-status={tool.status} className="text-xs text-ink-soft">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon
          name={tool.status === 'error' ? 'close' : tool.kind === 'read' ? 'search' : 'pencil'}
          className="size-3 shrink-0 text-ink-faint"
        />
        <span className={tool.status === 'undone' ? 'line-through' : ''}>{line}</span>
        {mark ? <span className="text-ink-faint">{mark}</span> : null}
        {tool.status === 'done' && tool.undo ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUndo(tool)}
            className="rounded border border-ash px-1.5 py-0.5 text-ink hover:bg-paper-sunk disabled:opacity-50"
          >
            Undo
          </button>
        ) : null}
      </div>
      {tool.status === 'waiting' ? (
        <div className="mt-1.5 flex items-center gap-2 pl-5">
          <button
            type="button"
            data-testid="assistant-confirm"
            disabled={disabled}
            onClick={() => onConfirm(tool)}
            className="rounded-md bg-ink px-2.5 py-1 text-xs font-medium text-paper disabled:opacity-50"
          >
            Confirm
          </button>
          <span className="text-ink-faint">Nothing happens until you confirm.</span>
        </div>
      ) : null}
    </li>
  )
}
