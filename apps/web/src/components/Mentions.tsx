import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { type Mention, type MentionList, type MentionPage, mentionsApi } from '../api/mentions'
import { graphUrl, itemKindLabel, itemUrl } from '../lib/fileLinks'
import { useSession } from '../state/session'
import { useConfirm } from './ConfirmDialog'
import { Icon } from './Icon'

const NOTHING: MentionList = { linked: [], unlinked: [] }

const countOf = (pages: MentionPage[]) => pages.reduce((n, page) => n + page.mentions.length, 0)

/**
 * At the foot of an item's page: what links to it, and where its name is written without a link
 * (docs/PLAN-double-bracket-links.md). Nothing at all when nobody mentions it.
 */
export function Mentions({
  space,
  path,
  refreshKey,
  onLinked,
  strip = false,
  className = 'mt-10',
}: {
  /** Empty for a person or a clip, which are in no space. */
  space: string
  /** The item's file; `people/<email>` or `clips/<id>` for a person or a clip. */
  path: string
  /** Read again when this changes (the page was saved). */
  refreshKey?: unknown
  /** After a mention became a link. */
  onLinked?: () => void
  /** Under a full-window canvas or grid: folded, in a strip that never pushes it out. */
  strip?: boolean
  className?: string
}) {
  const { notify, spaces } = useSession()
  const { confirm, dialog } = useConfirm()
  const [list, setList] = useState<{ of: string; found: MentionList } | null>(null)
  const [linking, setLinking] = useState(false)
  const of = `${space}/${path}`

  const load = useCallback(
    () =>
      mentionsApi.list(space, path).then(
        (found) => setList({ of: `${space}/${path}`, found }),
        // A page reads fine without this, so it says nothing.
        () => {},
      ),
    [space, path],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refreshKey` asks for another read.
  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const kindOf = (name: string) => spaces.find((s) => s.name === name)?.kind
  const link = async (page: MentionPage, mention: Mention) => {
    if (kindOf(space) === 'personal' && kindOf(page.space) === 'team') {
      const yes = await confirm({
        title: 'Link to something personal?',
        message: `“${page.title}” is a team page and this is in your Personal space. The team will see the link, but only you can open it.`,
        confirmLabel: 'Link it',
        testId: 'link-personal',
      })
      if (!yes) return
    }
    setLinking(true)
    try {
      await mentionsApi.link({
        item: { space, path },
        page: { space: page.space, path: page.path },
        at: mention.at,
        words: mention.words,
      })
      onLinked?.()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Couldn’t add the link.')
    }
    await load()
    setLinking(false)
  }

  const { linked, unlinked } = list?.of === of ? list.found : NOTHING
  if (linked.length === 0 && unlinked.length === 0) return dialog
  return (
    <section
      aria-label="Mentions"
      data-testid="mentions"
      className={`border-t border-ash font-sans text-sm ${
        strip ? 'max-h-[40%] shrink-0 overflow-y-auto px-4 pt-1' : `pt-4 ${className}`
      }`}
    >
      {linked.length > 0 ? (
        <Group title="Linked mentions" count={countOf(linked)} open={!strip} tight={strip}>
          {linked.map((page) => (
            <Page key={`${page.space}/${page.path}`} page={page} label={labelFor(page, kindOf)} />
          ))}
        </Group>
      ) : null}
      {unlinked.length > 0 ? (
        <Group title="Unlinked mentions" count={countOf(unlinked)} tight={strip}>
          {unlinked.map((page) => (
            <Page
              key={`${page.space}/${page.path}`}
              page={page}
              label={labelFor(page, kindOf)}
              {...(page.canLink ? { onLink: (m: Mention) => void link(page, m) } : {})}
              busy={linking}
            />
          ))}
        </Group>
      ) : null}
      <Link
        to={graphUrl({ space, path })}
        data-testid="mentions-graph"
        className="mb-2 inline-flex min-h-9 items-center gap-2 text-ink-soft hover:text-ink"
      >
        <Icon name="graph" className="size-3.5 shrink-0" />
        See it in the graph
      </Link>
      {dialog}
    </section>
  )
}

function labelFor(page: MentionPage, kindOf: (space: string) => string | undefined): string {
  const where = kindOf(page.space) === 'personal' ? 'Personal' : 'Team'
  return `${itemKindLabel(page)} · ${where}`
}

function Group({
  title,
  count,
  open = false,
  tight,
  children,
}: {
  title: string
  count: number
  open?: boolean
  tight: boolean
  children: ReactNode
}) {
  return (
    <details open={open} className={`group ${tight ? 'mb-1' : 'mb-3'}`}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-ink-soft select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <Icon
          name="chevron"
          className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
        />
        <span className="font-medium">{title}</span>
        <span className="text-ink-faint tabular-nums">{count}</span>
      </summary>
      <ul className="mt-1 space-y-3 pl-5.5">{children}</ul>
    </details>
  )
}

function Page({
  page,
  label,
  onLink,
  busy = false,
}: {
  page: MentionPage
  label: string
  onLink?: (mention: Mention) => void
  busy?: boolean
}) {
  return (
    <li>
      <div className="flex items-baseline gap-2">
        <Link
          to={itemUrl(page)}
          className="min-w-0 truncate font-medium text-ink hover:text-ember-strong hover:underline"
        >
          {page.title}
        </Link>
        <span className="shrink-0 text-xs text-ink-faint">{label}</span>
      </div>
      <ul className="mt-1 space-y-1">
        {page.mentions.map((mention) => (
          <li
            key={`${mention.comment ?? ''}${mention.at}`}
            className="flex items-start gap-3 text-ink-soft"
          >
            <span className="min-w-0 flex-1 break-words">
              {mention.comment ? (
                <Link
                  to={`${itemUrl(page)}#comment-${mention.comment}`}
                  className="mr-1.5 text-xs text-ink-faint underline-offset-2 hover:text-ink hover:underline"
                >
                  Comment
                </Link>
              ) : null}
              {mention.before}
              <mark className="rounded-sm bg-ember/15 px-0.5 text-ink">{mention.match}</mark>
              {mention.after}
            </span>
            {onLink && mention.words && !mention.comment ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => onLink(mention)}
                className="min-h-11 shrink-0 rounded-md border border-ash-strong px-3 py-0.5 text-xs text-ink-soft md:min-h-0 md:px-2 hover:border-ember hover:text-ink disabled:opacity-50"
              >
                Link
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </li>
  )
}
