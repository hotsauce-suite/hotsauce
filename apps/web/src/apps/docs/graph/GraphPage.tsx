// Docs → Graph (docs/PLAN-double-bracket-links.md, R23 and R24): the pages the member can open and
// the links between them, all of them or the ones around one page.

import type { GraphNode, LinkGraph } from '@hotsauce/format'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { mentionsApi } from '../../../api/mentions'
import { PageHeader } from '../../../components/PageHeader'
import { itemKindLabel, itemUrl } from '../../../lib/fileLinks'
import { useSession } from '../../../state/session'
import { GraphCanvas } from './GraphCanvas'
import { GROUPS, type GroupId, graphView, groupOf, nodeKey } from './graphView'

const MAX_FOUND = 8
const MAX_NEAR = 50
const SETTLED_MS = 200

export default function GraphPage() {
  const { spaces, spaceLabel } = useSession()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const around = params.get('around')
  const steps = Math.min(3, Math.max(1, Number(params.get('steps')) || 1))

  const [graph, setGraph] = useState<LinkGraph | null>(null)
  const [failed, setFailed] = useState(false)
  const [space, setSpace] = useState('')
  const [words, setWords] = useState('')
  const [alone, setAlone] = useState(true)
  const [without, setWithout] = useState<ReadonlySet<GroupId>>(new Set())

  const load = useCallback(() => {
    setFailed(false)
    mentionsApi.graph().then(setGraph, () => setFailed(true))
  }, [])
  useEffect(load, [load])

  // Around one page, only the kinds can be picked: nothing else is on screen to undo.
  const view = useMemo(
    () =>
      graph
        ? graphView(
            graph,
            around
              ? { space: '', without, words: '', alone: true, around, steps }
              : { space, without, words, alone, around, steps },
          )
        : null,
    [graph, space, without, words, alone, around, steps],
  )
  // A big graph takes a moment to lay out: not for each letter typed.
  const drawn = useSettled(view, words)
  const centre = around ? graph?.nodes.find((node) => nodeKey(node) === around) : undefined
  const groups = useMemo(() => new Set(graph?.nodes.map((node) => groupOf(node.kind))), [graph])
  const open = (node: GraphNode) => navigate(itemUrl(node))

  const set = (name: string, value: string | null) =>
    setParams(
      (was) => {
        const next = new URLSearchParams(was)
        if (value === null) next.delete(name)
        else next.set(name, value)
        return next
      },
      { replace: true },
    )

  return (
    <>
      <PageHeader title="Graph" />
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-ash/70 px-3 py-2 text-sm md:px-4">
        {around ? (
          <>
            <span className="min-w-0 truncate text-ink" data-testid="graph-around">
              Around{' '}
              {centre ? (
                <Link to={itemUrl(centre)} className="font-medium text-ember-strong underline">
                  {centre.title}
                </Link>
              ) : (
                'one page'
              )}
            </span>
            <label className="flex items-center gap-1.5 text-ink-soft">
              within
              <select
                value={steps}
                data-testid="graph-steps"
                onChange={(event) => set('steps', event.target.value)}
                className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-ink"
              >
                <option value={1}>1 link</option>
                <option value={2}>2 links</option>
                <option value={3}>3 links</option>
              </select>
            </label>
            <Link
              to="/docs/graph"
              className="flex h-9 items-center rounded-lg px-2 text-ember-strong underline"
            >
              Show every page
            </Link>
          </>
        ) : (
          <>
            <div className="relative w-full sm:w-56">
              <input
                type="search"
                value={words}
                onChange={(event) => setWords(event.target.value)}
                placeholder="Find a page"
                aria-label="Find a page"
                data-testid="graph-words"
                className="h-9 w-full rounded-lg border border-ash-strong bg-paper-raised px-3 text-ink placeholder:text-ink-faint"
              />
            </div>
            {spaces.length > 1 ? (
              <select
                value={space}
                aria-label="Space"
                data-testid="graph-space"
                onChange={(event) => setSpace(event.target.value)}
                className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-2 text-ink"
              >
                <option value="">Every space</option>
                {spaces.map((s) => (
                  <option key={s.name} value={s.name}>
                    {spaceLabel(s.name)}
                  </option>
                ))}
              </select>
            ) : null}
            <label className="flex min-h-9 items-center gap-2 px-1 text-ink-soft">
              <input
                type="checkbox"
                checked={alone}
                data-testid="graph-alone"
                onChange={(event) => setAlone(event.target.checked)}
                className="size-4 accent-ember"
              />
              Pages with no links
            </label>
          </>
        )}
        <fieldset className="flex flex-wrap items-center gap-1 md:ml-auto">
          <legend className="sr-only">What to show</legend>
          {GROUPS.filter((group) => groups.has(group.id)).map((group) => {
            const on = !without.has(group.id)
            return (
              <button
                key={group.id}
                type="button"
                aria-pressed={on}
                data-testid={`graph-group-${group.id}`}
                onClick={() =>
                  setWithout((was) => {
                    const next = new Set(was)
                    if (!next.delete(group.id)) next.add(group.id)
                    return next
                  })
                }
                className={`flex h-8 items-center gap-1.5 rounded-full px-2.5 hover:bg-paper-sunk ${on ? 'text-ink' : 'text-ink-faint line-through'}`}
              >
                <span
                  aria-hidden="true"
                  className={`size-2.5 rounded-full ${on ? '' : 'opacity-30'}`}
                  style={{ background: `var(${group.color})` }}
                />
                {group.label}
              </button>
            )
          })}
        </fieldset>
      </div>

      {around && view && view.nodes.length > 1 ? (
        // The picture, for the keyboard and screen readers.
        <ul
          aria-label="Pages shown"
          data-testid="graph-near"
          className="sr-only shrink-0 flex-wrap gap-x-4 gap-y-1 border-b border-ash/70 px-3 py-2 text-sm focus-within:not-sr-only focus-within:flex md:px-4"
        >
          {view.nodes
            .filter((node) => nodeKey(node) !== around)
            .slice(0, MAX_NEAR)
            .map((node) => (
              <Found key={nodeKey(node)} node={node} />
            ))}
        </ul>
      ) : null}
      {words.trim() && !around && view && view.nodes.length > 0 ? (
        <ul
          aria-label="Pages found"
          data-testid="graph-found"
          className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-b border-ash/70 px-3 py-2 text-sm md:px-4"
        >
          {view.nodes.slice(0, MAX_FOUND).map((node) => (
            <Found key={nodeKey(node)} node={node} />
          ))}
          {view.nodes.length > MAX_FOUND ? (
            <li className="text-ink-faint">and {view.nodes.length - MAX_FOUND} more</li>
          ) : null}
        </ul>
      ) : null}

      {failed ? (
        <Said>
          Couldn’t load the graph.{' '}
          <button type="button" onClick={load} className="text-ember-strong underline">
            Try again
          </button>
        </Said>
      ) : !graph || !view ? (
        <Said>Loading the graph…</Said>
      ) : graph.nodes.length === 0 ? (
        <Said>
          Nothing to show yet. Write a doc and type <code>[[</code> in it to link to something else.
        </Said>
      ) : view.nodes.length === 0 ? (
        <Said>{around ? 'That page has no links yet.' : 'No page fits what you picked.'}</Said>
      ) : (
        <GraphCanvas view={drawn ?? view} around={around} onOpen={open} />
      )}
      {graph?.more ? (
        <p className="shrink-0 border-t border-ash/70 px-4 py-2 text-xs text-ink-faint">
          There is too much to show at once: this is the {graph.nodes.length.toLocaleString()} best
          linked pages, and the newest links.
        </p>
      ) : null}
    </>
  )
}

function Found({ node }: { node: GraphNode }) {
  return (
    <li className="flex max-w-full items-baseline gap-1.5">
      <Link to={itemUrl(node)} className="truncate text-ember-strong underline">
        {node.title}
      </Link>
      <span className="shrink-0 text-xs text-ink-faint">{itemKindLabel(node)}</span>
    </li>
  )
}

/** `value` now, except while `typed` is still changing: then once it stops. */
function useSettled<T>(value: T, typed: string): T {
  const [kept, setKept] = useState({ value, typed })
  const waiting = kept.typed !== typed
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setKept({ value, typed }), SETTLED_MS)
    return () => clearTimeout(timer)
  }, [waiting, value, typed])
  if (!waiting && kept.value !== value) setKept({ value, typed })
  return waiting ? kept.value : value
}

function Said({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-center text-ink-soft">
      <p data-testid="graph-said">{children}</p>
    </div>
  )
}
