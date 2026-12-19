import { useState } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import { hotsauceTarget } from '../../../components/assistant/tools'
import { Icon } from '../../../components/Icon'
import { IconButton } from '../../../components/TopBar'
import { fileUrl } from '../../../lib/paths'
import type { LiveAssistCard } from './useLiveAssist'

const urlTransform = (url: string) => (url.startsWith('hearth:') ? url : defaultUrlTransform(url))

function resolveHref(href: string): string | null {
  const target = hotsauceTarget(href)
  if (target) return fileUrl(target.space, target.path)
  if (/^https?:\/\//i.test(href)) return href
  return null
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/**
 * Collapsible right-hand Live assist pane on desktop/Mac and third tab on compact/phone screens
 * (docs/PLAN-live-assist.md R6, R7).
 */
export function LiveAssistPane({
  enabled,
  available,
  recording,
  cards,
  busy,
  error,
  compact,
  onEnable,
  onDisable,
  onClose,
  onAnswerLast,
  onAsk,
  onDigDeeper,
  onAddToNotes,
  onDismiss,
}: {
  enabled: boolean
  available: boolean
  recording: boolean
  cards: readonly LiveAssistCard[]
  busy: boolean
  error: string | null
  compact: boolean
  onEnable: () => void
  onDisable: () => void
  onClose?: () => void
  onAnswerLast: () => void
  onAsk: (question: string) => void
  onDigDeeper: (card: LiveAssistCard) => void
  onAddToNotes: (card: LiveAssistCard) => void
  onDismiss: (id: string) => void
}) {
  const [question, setQuestion] = useState('')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = question.trim()
    if (!trimmed || busy) return
    onAsk(trimmed)
    setQuestion('')
  }

  return (
    <aside
      aria-label="Live assist"
      data-testid="live-assist-pane"
      className={
        compact
          ? 'flex min-h-0 flex-1 flex-col bg-paper'
          : 'flex min-h-0 w-[min(25rem,40vw)] shrink-0 flex-col border-l border-ash/70 bg-paper-raised/40'
      }
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-ash/60 px-3.5">
        <Icon name="sparkle" className="size-4 text-ember" />
        <span className="text-sm font-medium text-ink">Live assist</span>
        {enabled && recording ? (
          <span
            className="inline-flex items-center gap-1.5 rounded-full bg-ember-wash px-2 py-0.5 text-xs text-ember-strong"
            data-testid="live-assist-listening"
          >
            <span className="size-1.5 rounded-full bg-ember" aria-hidden="true" />
            Listening
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {enabled ? (
            <button
              type="button"
              data-testid="live-assist-pause-toggle"
              onClick={onDisable}
              className="rounded-lg px-2 py-1 text-xs text-ink-soft hover:bg-ash/40 hover:text-ink"
            >
              Turn off
            </button>
          ) : null}
          {!compact && onClose ? (
            <IconButton
              icon="close"
              label="Hide Live assist"
              testId="live-assist-close"
              onClick={onClose}
            />
          ) : null}
        </div>
      </div>

      {!available ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <Icon name="sparkle" className="size-6 text-ink-faint" />
          <p className="mt-3 text-sm font-medium text-ink">Live assist isn’t set up yet</p>
          <p className="mt-1 text-xs text-ink-soft">
            An admin can add an Anthropic API key in Settings to turn on Live assist.
          </p>
        </div>
      ) : !enabled ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <Icon name="sparkle" className="size-6 text-ember" />
          <p className="mt-3 text-sm font-medium text-ink">Private real-time help during calls</p>
          <p className="mt-1 max-w-xs text-xs text-ink-soft">
            Watches the live transcript, pulls relevant info from your workspace and the web, and
            drafts quick answers — only you can see it.
          </p>
          <button
            type="button"
            data-testid="live-assist-start"
            onClick={onEnable}
            className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-ember px-3.5 text-sm font-medium text-white hover:bg-ember-strong"
          >
            <Icon name="sparkle" className="size-4" />
            Turn on Live assist
          </button>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
            {error ? (
              <div
                role="alert"
                data-testid="live-assist-error"
                className="mb-3 rounded-lg border border-ember/30 bg-ember-wash px-3 py-2 text-xs text-ink"
              >
                {error}
              </div>
            ) : null}

            {cards.length === 0 ? (
              <div
                data-testid="live-assist-empty"
                className="rounded-xl border border-dashed border-ash bg-paper/70 p-4 text-center"
              >
                <p className="text-sm font-medium text-ink">Listening quietly…</p>
                <p className="mt-1 text-xs text-ink-soft">
                  Drafted answers and workspace or web context will appear here as questions and
                  topics come up. Newest cards show at the top.
                </p>
              </div>
            ) : (
              <div className="space-y-3" data-testid="live-assist-cards">
                {cards.map((card) => (
                  <article
                    key={card.id}
                    data-testid="live-assist-card"
                    data-kind={card.kind}
                    className="rounded-xl border border-ash/80 bg-paper p-3 shadow-xs"
                  >
                    <div className="flex items-start gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          card.kind === 'answer'
                            ? 'bg-ember-wash text-ember-strong'
                            : 'bg-ash/50 text-ink-soft'
                        }`}
                      >
                        {card.kind === 'answer' ? 'Drafted answer' : 'Context'}
                      </span>
                      <span className="ml-auto text-[11px] text-ink-faint">
                        {formatTime(card.createdAt)}
                      </span>
                      <button
                        type="button"
                        aria-label="Dismiss card"
                        data-testid="live-assist-dismiss"
                        onClick={() => onDismiss(card.id)}
                        className="-mr-1 -mt-0.5 rounded p-0.5 text-ink-faint hover:bg-ash/40 hover:text-ink"
                      >
                        <Icon name="close" className="size-3.5" />
                      </button>
                    </div>

                    {card.quote ? (
                      <p className="mt-1.5 border-l-2 border-ash pl-2 text-xs italic text-ink-soft">
                        “{card.quote}”
                      </p>
                    ) : null}

                    {card.toolLabel ? (
                      <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-soft">
                        <span
                          className="size-1.5 animate-pulse rounded-full bg-ember"
                          aria-hidden="true"
                        />
                        {card.toolLabel}
                      </p>
                    ) : null}

                    {card.text ? (
                      <div className="prose-sm mt-2 space-y-1.5 text-sm leading-relaxed text-ink [&_a]:text-ember [&_a]:underline [&_li]:ml-4 [&_li]:list-disc [&_strong]:font-semibold">
                        <Markdown
                          urlTransform={urlTransform}
                          components={{
                            img: () => null,
                            a: ({ href = '', children }) => {
                              const resolved = resolveHref(href)
                              if (!resolved) return <span>{children}</span>
                              return (
                                <a href={resolved} target="_blank" rel="noopener noreferrer">
                                  {children}
                                </a>
                              )
                            },
                          }}
                        >
                          {card.text}
                        </Markdown>
                      </div>
                    ) : card.status === 'streaming' && !card.toolLabel ? (
                      <p className="mt-2 text-xs text-ink-faint">Thinking…</p>
                    ) : null}

                    {card.sources.length > 0 ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {card.sources.map((src) => {
                          const resolved = resolveHref(src.href)
                          if (!resolved) return null
                          return (
                            <a
                              key={src.href}
                              href={resolved}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1 rounded-md border border-ash/80 bg-paper-raised px-2 py-0.5 text-[11px] text-ink-soft hover:border-ember hover:text-ink"
                            >
                              <Icon
                                name={src.kind === 'workspace' ? 'docs' : 'external'}
                                className="size-3 shrink-0"
                              />
                              <span className="truncate">{src.label}</span>
                            </a>
                          )
                        })}
                      </div>
                    ) : null}

                    {card.status === 'done' ? (
                      <div className="mt-2.5 flex items-center gap-2 border-t border-ash/50 pt-2">
                        <button
                          type="button"
                          data-testid="live-assist-add-notes"
                          disabled={card.addedToNotes}
                          onClick={() => onAddToNotes(card)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-soft hover:bg-ash/40 hover:text-ink disabled:cursor-default disabled:opacity-70"
                        >
                          <Icon name={card.addedToNotes ? 'check' : 'plus'} className="size-3.5" />
                          {card.addedToNotes ? 'Added to notes' : 'Add to notes'}
                        </button>
                        <button
                          type="button"
                          data-testid="live-assist-dig-deeper"
                          disabled={busy}
                          onClick={() => onDigDeeper(card)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-soft hover:bg-ash/40 hover:text-ink disabled:opacity-50"
                        >
                          Dig deeper
                        </button>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-ash/70 bg-paper/90 p-3">
            <div className="mb-2 flex items-center gap-2">
              <button
                type="button"
                data-testid="live-assist-answer-last"
                disabled={busy}
                onClick={onAnswerLast}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ash bg-paper-raised px-2.5 text-xs font-medium text-ink hover:border-ember disabled:opacity-50"
              >
                <Icon name="sparkle" className="size-3.5 text-ember" />
                Answer last question
              </button>
            </div>
            <form onSubmit={submit} className="flex items-center gap-1.5">
              <input
                type="text"
                data-testid="live-assist-input"
                aria-label="Ask Live assist"
                placeholder="Ask anything about this call…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={busy}
                className="h-9 min-w-0 flex-1 rounded-lg border border-ash bg-paper-raised px-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                data-testid="live-assist-send"
                aria-label="Send question"
                disabled={busy || !question.trim()}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-ember text-white hover:bg-ember-strong disabled:opacity-40"
              >
                <Icon name="send" className="size-4" />
              </button>
            </form>
          </div>
        </>
      )}
    </aside>
  )
}
