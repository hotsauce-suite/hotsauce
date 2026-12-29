import { addDays, plainWikiLinks } from '@hotsauce/format'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useMatches, useNavigate, useParams, useSearchParams } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import {
  memberTimeZone,
  type Priority,
  type TaskPatch,
  type TaskView,
  taskKey,
  tasksApi,
} from '../../api/tasks'
import { product } from '../../brand/product'
import { useShell } from '../../components/AppShell'
import { Dialog } from '../../components/Dialog'
import { EmptyState } from '../../components/EmptyState'
import { Icon } from '../../components/Icon'
import {
  ListBar,
  ListColumn,
  ListPanel,
  type ListTab,
  listHeading,
  matchesName,
} from '../../components/ListBar'
import { listCardClass } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { MainButton, MoreMenu } from '../../components/PageHeader'
import { useTidy } from '../../components/tidy/useTidy'
import { isSpicy } from '../../eggs/logic'
import { burstFromLastClick } from '../../eggs/peppers'
import { useCommands } from '../../keyboard/commands'
import { useShortcut } from '../../keyboard/shortcuts'
import { useSession } from '../../state/session'
import { MeetingsPageHeader, primaryButton, secondaryButton } from '../meetings/components/common'
import { useNow } from '../meetings/components/RecordingIndicator'
import { FromMeetings } from './FromMeetings'
import {
  completedCopy,
  effectiveOrder,
  groupTasks,
  homeViewOf,
  isReorderable,
  itemUrl,
  orderForMove,
  sectionGroups,
  type TaskViewSpec,
  todayIn,
  viewUrl,
  withPatch,
} from './logic'
import { QuickAdd } from './QuickAdd'
import type { TasksRouteKind } from './routes'
import { SectionHeading, SectionToolbar, useSections } from './Sections'
import { familyRoots, useSubtaskExpansion, visibleFamilyRows } from './subtasks'
import { TaskDetail } from './TaskDetail'
import { TaskList } from './TaskList'
import { TaskRow } from './TaskRow'
import { errorMessage, tasksBus, useTaskList, useTasksChanged } from './useTaskList'
import { usePeople, useProjects, useTaskSpaces } from './useTaskMeta'

/** How long a completed row takes to slide out before the list drops it. */
export const LEAVE_MS = 260
/** How long Undo is offered after completing a task. */
export const UNDO_MS = 5000

interface Toast {
  id: number
  message: string
  family?: string
  undo?: () => void
}

const TITLES: Record<Exclude<TaskViewSpec['id'], 'project'>, string> = {
  inbox: 'Inbox',
  today: 'Today',
  upcoming: 'Upcoming',
  all: 'All tasks',
  done: 'Done',
}

/** The lists as tabs above the list: each is its own address, like the sidebar's links. */
const TABS: ListTab<Exclude<TaskViewSpec['id'], 'project'>>[] = [
  { id: 'inbox', label: 'Inbox', to: '/tasks', testId: 'tasks-tab-inbox' },
  { id: 'today', label: 'Today', to: '/tasks/today', testId: 'tasks-tab-today' },
  { id: 'upcoming', label: 'Upcoming', to: '/tasks/upcoming', testId: 'tasks-tab-upcoming' },
  { id: 'all', label: 'All', to: '/tasks/all', testId: 'tasks-tab-all' },
  { id: 'done', label: 'Done', to: '/tasks/done', testId: 'tasks-tab-done' },
]

/** A headline and one sentence for each empty list (docs/PLAN-consistency.md, requirement 5). */
const EMPTY: Record<TaskViewSpec['id'], readonly [string, string]> = {
  inbox: ['Your inbox is clear', 'Add a task, or press q.'],
  today: ['Nothing due today', 'Tasks with today’s date, and anything overdue, show here.'],
  upcoming: ['Nothing scheduled', 'Tasks due in the next two weeks show here.'],
  all: ['No open tasks', 'Every open task, in every project, shows here.'],
  done: ['Nothing done yet', 'Tasks you finish stay here for 30 days.'],
  project: ['No open tasks in this project', 'Add one above, or give a task this project.'],
}

function useRouteKind(): TasksRouteKind {
  const matches = useMatches()
  for (let i = matches.length - 1; i >= 0; i--) {
    const handle = matches[i]?.handle as { tasksKind?: TasksRouteKind } | undefined
    if (handle?.tasksKind) return handle.tasksKind
  }
  return 'inbox'
}

/** Every list of Hotsauce Tasks, with quick add, the detail panel, shortcuts and Undo. */
export default function TasksPage() {
  const kind = useRouteKind()
  const params = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const session = useSession()
  const { compact } = useShell()
  const tz = useMemo(memberTimeZone, [])
  const nowMs = useNow(60_000)
  const now = useMemo(() => new Date(nowMs), [nowMs])
  const today = todayIn(tz, now)
  const me = session.me?.principal.email
  const spaces = useTaskSpaces()
  const people = usePeople()
  const projects = useProjects()
  const notify = session.notify

  useEffect(() => {
    document.title = `${product()} Tasks`
  }, [])

  // The open task (item route), and the list it shows in.
  const itemKey =
    kind === 'item' && params.space && params.id ? `${params.space}/${params.id}` : null
  const fromState = (location.state as { from?: TaskViewSpec } | null)?.from
  const [fetched, setFetched] = useState<TaskView | null>(null)
  const [itemView, setItemView] = useState<TaskViewSpec | null>(fromState ?? null)
  const [missing, setMissing] = useState(false)
  const [revision, setRevision] = useState(0)
  const [parentOptions, setParentOptions] = useState<TaskView[]>([])
  useTasksChanged(() => setRevision((r) => r + 1))
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision refreshes the open task after local or remote writes.
  useEffect(() => {
    if (!itemKey || !params.space) return
    let live = true
    tasksApi.list({ space: params.space, status: 'all', parent: '' }).then(
      (rows) => {
        if (live) setParentOptions(rows)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [itemKey, params.space, revision])

  useEffect(() => {
    if (fromState) setItemView(fromState)
  }, [fromState])

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision refreshes the open task after local or remote writes.
  useEffect(() => {
    if (!itemKey || !params.space || !params.id) {
      setFetched(null)
      setMissing(false)
      return
    }
    let live = true
    tasksApi.get(params.space, params.id).then(
      (task) => {
        if (!live) return
        setFetched(task)
        setMissing(false)
        setItemView((v) => v ?? homeViewOf(task, todayIn(tz)))
      },
      (err: unknown) => {
        if (!live) return
        setMissing(true)
        setItemView((v) => v ?? { id: 'inbox' })
        if (!(err instanceof HotsauceApiError && err.status === 404)) notify(errorMessage(err))
      },
    )
    return () => {
      live = false
    }
  }, [itemKey, params.space, params.id, tz, notify, revision])

  const view: TaskViewSpec = useMemo(() => {
    if (kind === 'item') return itemView ?? { id: 'inbox' }
    if (kind === 'project')
      return { id: 'project', space: params.space ?? '', project: params.name ?? '' }
    return { id: kind }
  }, [kind, itemView, params.space, params.name])

  const list = useTaskList(view, { today, now, onError: notify })
  const tidy = useTidy(
    'tasks',
    useCallback(() => tasksBus.emit({ type: 'changed' }), []),
  )
  // For timers that fire after the view may have changed: write into the list shown then.
  const listRef = useRef(list)
  listRef.current = list
  const [q, setQ] = useState('')
  // Each list starts unsearched; opening a task from a list keeps what was typed.
  const listUrl = viewUrl(view)
  // biome-ignore lint/correctness/useExhaustiveDependencies: listUrl is the trigger.
  useEffect(() => setQ(''), [listUrl])
  // The row's search filters the list on screen by name (PLAN-consistency, requirement 13).
  const tasks = useMemo(
    () =>
      q.trim()
        ? (list.tasks?.filter((t) => matchesName(plainWikiLinks(t.title), q)) ?? null)
        : list.tasks,
    [list.tasks, q],
  )
  const space =
    view.id === 'project' ? view.space : view.id === 'inbox' ? (spaces.personal ?? '') : ''
  const sections = useSections(space, view.id === 'project' ? view.project : '', notify)
  const board = !!space && sections.layout === 'board'
  // Board takes the whole window for its columns; the rows around it keep List's reading width.
  const readable = board ? 'max-w-3xl' : ''
  const [target, setTarget] = useState('')
  useEffect(() => {
    if (listUrl) setTarget('')
  }, [listUrl])
  const expansion = useSubtaskExpansion()
  const independentDates = view.id === 'today' || view.id === 'upcoming'
  const groups = useMemo(
    () =>
      !tasks
        ? []
        : space
          ? sectionGroups(familyRoots(tasks, independentDates), sections.sections, space)
          : groupTasks(view, familyRoots(tasks, independentDates), today),
    [space, tasks, sections.sections, view, today, independentDates],
  )
  const names = space
    ? groups
        .filter((g) => !g.shared)
        .map((g) => g.key)
        .filter(Boolean)
    : []
  const saveSections = async (change: Parameters<typeof sections.save>[0]) => {
    const saved = await sections.save(change)
    if (saved && change.from) tasksBus.emit({ type: 'changed' })
    return saved
  }
  const flat = useMemo(
    () =>
      visibleFamilyRows(
        groups.flatMap((g) => g.tasks),
        expansion.expanded,
        independentDates,
      ),
    [groups, expansion.expanded, independentDates],
  )

  const detail = itemKey ? (list.find(itemKey) ?? fetched) : null
  const detailKey = detail ? taskKey(detail) : null

  // ---------------------------------------------------------------------------- state
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const pendingRef = useRef(new Set<string>())
  const [pendingFamilies, setPendingFamilies] = useState<ReadonlySet<string>>(new Set())
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const [quickOpen, setQuickOpen] = useState(false)
  // The `e` shortcut: which task's title to focus, and a counter so pressing it again refocuses.
  const [focusTitle, setFocusTitle] = useState<{ key: string; n: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<TaskView | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (detailKey) setSelectedKey(detailKey)
    // Opening another task (or closing this one) forgets a pending focus.
    setFocusTitle((f) => (f && f.key === detailKey ? f : null))
  }, [detailKey])

  useEffect(() => tasksBus.on((e) => e.type === 'quick-add' && setQuickOpen(true)), [])
  useEffect(() => {
    if ((location.state as { quickAdd?: boolean } | null)?.quickAdd) setQuickOpen(true)
  }, [location.state])
  // The phone's shortcuts (lib/phoneShortcuts.ts): ?new=1 opens quick add, ?ramble=1 opens it
  // straight into Ramble. The address is tidied at once, so Back or a reload doesn't do it again.
  const [search, setSearch] = useSearchParams()
  const [startRambling, setStartRambling] = useState(false)
  const rambleStarted = useCallback(() => setStartRambling(false), [])
  useEffect(() => {
    const ramble = search.get('ramble') === '1'
    if (!ramble && search.get('new') !== '1') return
    setQuickOpen(true)
    if (ramble) setStartRambling(true)
    const rest = new URLSearchParams(search)
    rest.delete('new')
    rest.delete('ramble')
    setSearch(rest, { replace: true })
  }, [search, setSearch])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const showToast = useCallback((t: Omit<Toast, 'id'>) => {
    clearTimeout(toastTimer.current)
    const id = Date.now()
    setToast({ ...t, id })
    toastTimer.current = setTimeout(() => setToast((c) => (c?.id === id ? null : c)), UNDO_MS)
  }, [])

  // -------------------------------------------------------------------------- actions
  const openTask = (task: TaskView) => navigate(itemUrl(task), { state: { from: view } })
  const closeDetail = () => navigate(viewUrl(view))

  const patch = (task: TaskView, change: TaskPatch) => {
    const key = taskKey(task)
    list
      .mutate(key, withPatch(task, change, tz), () => tasksApi.update(task.space, task.id, change))
      .then(
        (result) => {
          if (result && fetched && taskKey(result) === taskKey(fetched)) setFetched(result)
        },
        (err: unknown) => {
          // Someone changed the title or notes being overwritten: show theirs.
          if (err instanceof HotsauceApiError && err.status === 409) {
            tasksApi.get(task.space, task.id).then(list.adopt, () => {})
          }
        },
      )
  }

  const toggle = (task: TaskView) => {
    const key = taskKey(task)
    const family = `${task.space}/${task.parent ?? task.id}`
    if (pendingRef.current.has(family)) return
    pendingRef.current.add(family)
    setPendingFamilies(new Set(pendingRef.current))
    const settled = () => {
      pendingRef.current.delete(family)
      setPendingFamilies(new Set(pendingRef.current))
      setLeaving((s) => {
        const next = new Set(s)
        next.delete(key)
        return next
      })
    }
    if (task.status === 'done') {
      list
        .mutate(key, { ...task, status: 'open', completed: null, completedBy: null }, () =>
          tasksApi.reopen(task.space, task.id),
        )
        .catch(() => {})
        .finally(settled)
      return
    }
    if (isSpicy(task.title)) burstFromLastClick()
    setLeaving((s) => new Set(s).add(key))
    const pending = new Promise<TaskView | null>((resolve) => {
      setTimeout(() => {
        listRef.current
          .mutate(key, completedCopy(task, today, new Date()), () =>
            tasksApi.complete(task.space, task.id, tz),
          )
          .then(
            (result) => {
              settled()
              resolve(result)
            },
            () => {
              settled()
              resolve(null)
            },
          )
      }, LEAVE_MS)
    })
    void pending.then((done) => {
      if (!done) return
      showToast({
        family,
        message: task.recur
          ? `“${plainWikiLinks(task.title)}” moved to its next date`
          : `Completed “${plainWikiLinks(task.title)}”`,
        undo: () => {
          if (pendingRef.current.has(family)) return
          setToast(null)
          pendingRef.current.add(family)
          setPendingFamilies(new Set(pendingRef.current))
          const run = done.completionId
            ? () => tasksApi.undoCompletion(task.space, task.id, done.completionId as string)
            : task.recur
              ? () =>
                  tasksApi.update(
                    task.space,
                    task.id,
                    task.due
                      ? { due: task.due, ...(task.tz ? { tz: task.tz } : {}) }
                      : { due: null },
                  )
              : () => tasksApi.reopen(task.space, task.id)
          listRef.current
            .mutate(key, task, run)
            .catch(() => {})
            .finally(settled)
        },
      })
    })
  }

  const remove = (task: TaskView) => {
    setConfirmDelete(null)
    const key = taskKey(task)
    if (key === detailKey) closeDetail()
    list
      .mutate(key, null, async () => {
        await tasksApi.remove(task.space, task.id)
        return null
      })
      .then(() => showToast({ message: `Deleted “${plainWikiLinks(task.title)}”` }))
      .catch(() => {})
  }

  const move = (task: TaskView, toSpace: string) => {
    list
      .mutate(taskKey(task), { ...task, space: toSpace }, () =>
        tasksApi.move(task.space, task.id, toSpace),
      )
      .then((result) => {
        if (result) {
          setFetched(result)
          navigate(itemUrl(result), { replace: true, state: { from: view } })
        }
      })
      .catch(() => {})
  }

  const reorder = (rows: TaskView[], from: number, to: number) => {
    const task = rows[from]
    const order = orderForMove(rows, from, to)
    if (!task || order === null) return
    patch(task, { order })
  }

  const added = (task: TaskView) => {
    // A new task is never hidden by what's in the search.
    setQ('')
    list.adopt(task)
    setSelectedKey(taskKey(task))
    tasksBus.emit({ type: 'changed' })
  }

  // ------------------------------------------------------------------------ shortcuts
  const keyState = useRef({ flat, selectedKey, detail })
  keyState.current = { flat, selectedKey, detail }
  const actions = useRef({ toggle, patch, openTask, setConfirmDelete, today })
  actions.current = { toggle, patch, openTask, setConfirmDelete, today }

  // Bound through the one key listener (keyboard/shortcuts.ts), which skips typing, open
  // dialogs and menus, and Enter or Space on a focused control.
  const current = () => {
    const { flat: rows, selectedKey: sel, detail: open } = keyState.current
    const index = rows.findIndex((t) => taskKey(t) === sel)
    const selected = rows[index] ?? (open && taskKey(open) === sel ? open : undefined)
    return { rows, index, selected }
  }
  const select = (i: number) => {
    const { rows } = current()
    const t = rows[Math.max(0, Math.min(rows.length - 1, i))]
    if (!t) return
    setSelectedKey(taskKey(t))
    document
      .querySelector(`[data-testid="task-row"][data-key="${CSS.escape(taskKey(t))}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }
  /** Runs `act` on the selected task; with none selected the key is left alone. */
  const onSelected = (act: (task: TaskView, spec: string) => void) => (e: { spec: string }) => {
    const { selected } = current()
    if (!selected) return false
    act(selected, e.spec)
    return true
  }
  useShortcut('tasks.quickAdd', () => {
    setQuickOpen(true)
    return true
  })
  useShortcut('global.create', () => {
    setQuickOpen(true)
    return true
  })
  useShortcut('tasks.next', () => {
    const { index } = current()
    select(index === -1 ? 0 : index + 1)
    return true
  })
  useShortcut('tasks.previous', () => {
    const { index } = current()
    select(index === -1 ? 0 : index - 1)
    return true
  })
  useShortcut(
    'tasks.complete',
    onSelected((t) => actions.current.toggle(t)),
  )
  useShortcut(
    'tasks.open',
    onSelected((t) => actions.current.openTask(t)),
  )
  useShortcut(
    'tasks.edit',
    onSelected((t) => {
      actions.current.openTask(t)
      const k = taskKey(t)
      setFocusTitle((f) => ({ key: k, n: (f?.n ?? 0) + 1 }))
    }),
  )
  useShortcut(
    'tasks.delete',
    onSelected((t) => actions.current.setConfirmDelete(t)),
  )
  useShortcut(
    'tasks.priority',
    onSelected((t, spec) => {
      const p = Number(spec) as Priority
      if (p !== t.priority) actions.current.patch(t, { priority: p })
    }),
  )
  const due = (days: number) =>
    onSelected((t) => {
      const a = actions.current
      const date = days === 0 ? a.today : addDays(a.today, days)
      const time = t.due && t.due.length > 10 ? t.due.slice(10) : ''
      // A timed task keeps its own zone (a PATCH's tz is otherwise the member's).
      a.patch(t, { due: date + time, ...(time && t.tz ? { tz: t.tz } : {}) })
    })
  useShortcut('tasks.dueToday', due(0))
  useShortcut('tasks.dueTomorrow', due(1))

  // Keep native focus traversal unless a row was selected with list navigation.
  const indent = (out: boolean) => {
    if (detail || !isReorderable(view) || q.trim() || document.activeElement !== document.body)
      return false
    const { rows, index, selected } = current()
    if (!selected) return false
    if (out && selected.parent) {
      actions.current.patch(selected, { parent: null })
      return true
    }
    if (!out && !selected.parent && !selected.subtasks?.length) {
      const parent = rows
        .slice(0, index)
        .reverse()
        .find((t) => !t.parent && t.space === selected.space && t.status === 'open')
      if (!parent) return false
      if (!expansion.expanded.has(taskKey(parent))) expansion.toggle(parent)
      actions.current.patch(selected, { parent: parent.id })
      return true
    }
    return false
  }
  useShortcut('tasks.indent', () => indent(false))
  useShortcut('tasks.outdent', () => indent(true))

  // Command-K's "On this page": add, and act on the selected task.
  const chosen = current().selected
  const onChosen = (act: (task: TaskView) => void) => () => {
    const t = current().selected
    if (t) act(t)
  }
  useCommands(
    [
      {
        id: 'tasks-add',
        title: 'Add a task',
        group: 'page',
        icon: 'plus',
        keywords: ['new', 'quick', 'create'],
        shortcut: 'tasks.quickAdd',
        run: () => setQuickOpen(true),
      },
      ...(chosen
        ? (
            [
              {
                id: 'tasks-complete',
                title:
                  chosen.status === 'done'
                    ? `Reopen “${plainWikiLinks(chosen.title)}”`
                    : `Complete “${plainWikiLinks(chosen.title)}”`,
                icon: 'check',
                keywords: ['done', 'finish', 'tick'],
                shortcut: 'tasks.complete',
                run: onChosen((t) => actions.current.toggle(t)),
              },
              {
                id: 'tasks-due-today',
                title: 'Due today',
                icon: 'today',
                keywords: ['schedule', 'date'],
                shortcut: 'tasks.dueToday',
                run: onChosen((_t) => due(0)({ spec: 't' })),
              },
              {
                id: 'tasks-due-tomorrow',
                title: 'Due tomorrow',
                icon: 'upcoming',
                keywords: ['schedule', 'date', 'snooze'],
                shortcut: 'tasks.dueTomorrow',
                run: onChosen(() => due(1)({ spec: 'm' })),
              },
              {
                id: 'tasks-open',
                title: 'Open the task',
                icon: 'pencil',
                keywords: ['details', 'edit'],
                shortcut: 'tasks.open',
                run: onChosen((t) => actions.current.openTask(t)),
              },
              {
                id: 'tasks-delete',
                title: 'Delete the task',
                icon: 'trash',
                keywords: ['remove'],
                shortcut: 'tasks.delete',
                run: onChosen((t) => actions.current.setConfirmDelete(t)),
              },
            ] as const
          ).map((c) => ({ ...c, group: 'page' as const }))
        : []),
    ],
    chosen ? `${taskKey(chosen)}:${chosen.status}` : '',
  )

  // --------------------------------------------------------------------------- render
  const title =
    view.id === 'project' ? view.project : TITLES[view.id as Exclude<TaskViewSpec['id'], 'project'>]
  const projectNames = useMemo(
    () =>
      [...new Set(projects.filter((p) => p.space === detail?.space).map((p) => p.name))].sort(
        (x, y) => x.localeCompare(y),
      ),
    [projects, detail?.space],
  )
  const defaultSpace = view.id === 'project' && view.space === spaces.team ? 'team' : 'personal'
  // Dragging a filtered list would reorder around rows that aren't shown.
  const reorderable = isReorderable(view) && !q.trim()
  const moveCard = (key: string, target: HTMLElement, clientY: number) => {
    const group = groups.find((g) => !g.shared && g.key === target.dataset.group)
    if (!group || !space || !reorderable) return

    const task = flat.find((t) => taskKey(t) === key)
    if (!task || task.space !== space) return
    const rows = group.tasks.filter((t) => taskKey(t) !== key)
    const nodes = [...target.querySelectorAll<HTMLElement>('[data-board-card]')].filter(
      (n) => n.dataset.key !== key,
    )
    const at = nodes.filter((n) => {
      const rect = n.getBoundingClientRect()
      return rect.top + rect.height / 2 < clientY
    }).length
    const order =
      orderForMove([...rows, task], rows.length, at) ??
      (rows.length ? effectiveOrder(rows[rows.length - 1] as TaskView) + 1024 : 1024)
    patch(task, { section: group.key || null, order })
  }
  const open = list.tasks?.length ?? 0
  const searching = q.trim() !== ''
  // Under the row: whose project it is, or how many are open. Not while searching, when the
  // rows on screen are only the matches.
  const countLine =
    view.id === 'project'
      ? session.spaceLabel(view.space)
      : !searching && list.tasks && open > 0 && view.id !== 'done' && view.id !== 'today'
        ? `${open} open`
        : ''

  return (
    <>
      <MeetingsPageHeader title="Tasks">
        <MoreMenu>{(close) => tidy.menuItems(close)}</MoreMenu>
        <MainButton icon="plus" testId="tasks-add" onClick={() => setQuickOpen(true)}>
          New task
        </MainButton>
      </MeetingsPageHeader>
      <div className="flex min-h-0 flex-1">
        <div
          data-testid="tasks-page"
          data-view={view.id}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <ListColumn width={board ? 'full' : 'reading'} className="pb-28">
            <ListBar
              tabs={TABS}
              tab={view.id === 'project' ? null : view.id}
              tabsLabel="Task lists"
              search={{ value: q, onChange: setQ, label: 'Search tasks', testId: 'tasks-search' }}
              className="mb-4"
            />
            <ListPanel tab={view.id === 'project' ? null : view.id}>
              {/* A list's name is its tab; only a project, which has no tab, is named here. */}
              {view.id === 'project' || countLine ? (
                <div className="mb-4 flex items-baseline gap-3 px-1">
                  {view.id === 'project' ? (
                    <h2 data-testid="tasks-title" className={`min-w-0 truncate ${listHeading}`}>
                      <span className="mr-1 text-ink-faint">#</span>
                      {title}
                    </h2>
                  ) : null}
                  <span data-testid="tasks-count" className="shrink-0 text-sm text-ink-faint">
                    {countLine}
                  </span>
                </div>
              ) : null}

              {view.id === 'inbox' || view.id === 'all' ? (
                <div className={readable}>{tidy.line}</div>
              ) : null}
              {space && !q.trim() && (
                <SectionToolbar key={listUrl} board={board} save={saveSections} names={names} />
              )}
              {view.id !== 'done' ? (
                <div className={`mb-5 ${readable}`}>
                  <QuickAdd
                    key={viewUrl(view)}
                    defaultSection={target}
                    sectionNames={names}
                    list={
                      space
                        ? { space, project: view.id === 'project' ? view.project : '' }
                        : undefined
                    }
                    today={today}
                    tz={tz}
                    me={me}
                    people={people}
                    spaces={spaces}
                    defaultSpace={defaultSpace}
                    defaultProject={view.id === 'project' ? view.project : undefined}
                    dueTodayByDefault={view.id === 'today'}
                    open={quickOpen}
                    onOpenChange={(open) => {
                      setQuickOpen(open)
                      if (!open) setTarget('')
                    }}
                    onAdded={added}
                    onError={notify}
                    startRambling={startRambling}
                    onRambleStarted={rambleStarted}
                  />
                </div>
              ) : null}

              {list.error && list.tasks?.length === 0 ? (
                <LoadError things="tasks" onRetry={list.reload} />
              ) : tasks === null ? (
                <div
                  aria-hidden="true"
                  className={`space-y-2 ${readable}`}
                  data-testid="tasks-loading"
                >
                  {[0, 1, 2].map((n) => (
                    <div key={n} className="h-12 rounded-xl bg-paper-sunk/60" />
                  ))}
                </div>
              ) : tasks.length === 0 &&
                (!space || !!q.trim() || missing || (!board && !names.length)) ? (
                missing ? (
                  <EmptyState
                    icon="tasks"
                    title="That task isn’t here any more"
                    testId="tasks-empty"
                  />
                ) : q.trim() ? (
                  <EmptyState icon="tasks" title="No tasks match that" testId="tasks-no-match">
                    Search looks at the names of the tasks in this list.
                  </EmptyState>
                ) : (
                  <EmptyState icon="tasks" title={EMPTY[view.id][0]} testId="tasks-empty">
                    {EMPTY[view.id][1]}
                  </EmptyState>
                )
              ) : (
                <div
                  data-testid={board ? 'task-board' : 'task-groups'}
                  onPointerDown={(event) => {
                    if (
                      !board ||
                      !reorderable ||
                      event.button !== 0 ||
                      !event.isPrimary ||
                      (event.target as Element).closest('[data-task-nested]')
                    )
                      return
                    const row = (event.target as Element).closest<HTMLElement>('[data-board-card]')
                    const key = row?.dataset.key
                    if (!key || !row) return
                    const container = event.currentTarget
                    const { pointerId, clientX, clientY } = event
                    let dragging = false
                    const move = (e: PointerEvent) => {
                      if (e.pointerId !== pointerId) return
                      if (!dragging && Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5)
                        return
                      dragging = true
                      row.style.pointerEvents = 'none'
                      row.style.opacity = '0.6'
                      row.style.transform = `translate(${e.clientX - clientX}px, ${e.clientY - clientY}px)`
                    }
                    const end = (e: PointerEvent) => {
                      if (e.pointerId !== pointerId) return
                      window.removeEventListener('pointermove', move)
                      window.removeEventListener('pointerup', end)
                      window.removeEventListener('pointercancel', end)
                      if (!dragging) return
                      const target = [
                        ...container.querySelectorAll<HTMLElement>('[data-board-column]'),
                      ].find((column) => {
                        const rect = column.getBoundingClientRect()
                        return (
                          e.clientX >= rect.left &&
                          e.clientX < rect.right &&
                          e.clientY >= rect.top &&
                          e.clientY <= rect.bottom
                        )
                      })
                      row.style.pointerEvents = ''
                      row.style.opacity = ''
                      row.style.transform = ''
                      if (e.type === 'pointerup' && target && container.contains(target))
                        moveCard(key, target, e.clientY)
                    }
                    window.addEventListener('pointermove', move)
                    window.addEventListener('pointerup', end)
                    window.addEventListener('pointercancel', end)
                  }}
                  className={board ? 'flex items-stretch gap-4 overflow-x-auto pb-24' : 'space-y-6'}
                >
                  {groups.map((group) =>
                    !space && group.tasks.length === 0 && group.key === 'today' ? null : (
                      <section
                        key={group.shared ? 'shared' : `section:${group.key}`}
                        aria-label={group.title || title}
                        data-testid="task-group"
                        data-group={group.key}
                        data-board-column={board && !group.shared ? true : undefined}
                        className={
                          board
                            ? 'min-h-52 w-[clamp(14rem,calc((100%_-_2rem)/3),20rem)] shrink-0 rounded-xl bg-paper-sunk p-3'
                            : ''
                        }
                        onDragOver={(e) => {
                          if (board && reorderable) e.preventDefault()
                        }}
                        onDrop={(e) => {
                          if (!board || !reorderable || group.shared) return
                          e.preventDefault()
                          const column = e.dataTransfer.getData('text/x-task-column')
                          if (column) {
                            if (!names.includes(column) || !group.key || column === group.key)
                              return
                            const next = names.filter((n) => n !== column)
                            next.splice(names.indexOf(group.key), 0, column)
                            void saveSections({ sections: next })
                            return
                          }
                        }}
                      >
                        {space && !q.trim() && !group.shared ? (
                          <SectionHeading
                            name={group.key}
                            board={board}
                            names={names}
                            count={group.tasks.length}
                            save={saveSections}
                          />
                        ) : group.title ? (
                          <h2
                            className={`mb-1.5 flex items-baseline gap-2 px-1 text-xs font-semibold tracking-wide uppercase ${group.overdue ? 'text-ember-strong' : 'text-ink-faint'}`}
                          >
                            {group.title}
                            {group.detail ? (
                              <span className="font-normal tracking-normal normal-case">
                                {group.detail}
                              </span>
                            ) : null}
                            <span className="ml-auto font-normal tracking-normal">
                              {group.tasks.length}
                            </span>
                          </h2>
                        ) : null}
                        <TaskList
                          label={group.title || title}
                          tasks={group.tasks}
                          expanded={expansion.expanded}
                          onExpand={expansion.toggle}
                          independentDates={independentDates}
                          today={today}
                          now={now}
                          selectedKey={selectedKey}
                          leaving={leaving}
                          pendingFamilies={pendingFamilies}
                          showProject={view.id !== 'project'}
                          people={people}
                          onToggle={toggle}
                          onOpen={openTask}
                          onSelect={(t) => setSelectedKey(taskKey(t))}
                          board={board && reorderable && !group.shared}
                          onReorder={
                            reorderable && !board
                              ? (from, to) => reorder(group.tasks, from, to)
                              : undefined
                          }
                        />
                        {board && !group.shared && (
                          <button
                            type="button"
                            className="mt-2 w-full rounded-lg p-2 text-left text-sm text-ink-soft hover:bg-paper-raised"
                            onClick={() => {
                              setTarget(group.key)
                              setQuickOpen(true)
                              document.querySelector('[data-testid="tasks-page"]')?.scrollTo?.(0, 0)
                            }}
                          >
                            + Add task
                          </button>
                        )}
                      </section>
                    ),
                  )}
                </div>
              )}

              {view.id === 'today' && !searching ? (
                <div className={readable}>
                  <FromMeetings today={today} tz={tz} onAdded={added} onError={notify} />
                </div>
              ) : null}

              {view.id === 'project' && !searching ? (
                <div className={readable}>
                  <ProjectDone
                    space={view.space}
                    project={view.project}
                    today={today}
                    now={now}
                    onOpen={openTask}
                    onError={notify}
                  />
                </div>
              ) : null}

              <p className="mt-10 hidden text-[0.72rem] text-ink-faint md:block">
                q add · j/k move · {reorderable && !board ? 'Tab/Shift-Tab subtasks · ' : ''}x
                complete · Enter open · e edit · 1–4 priority · t today · m tomorrow · Delete
              </p>
            </ListPanel>
          </ListColumn>
        </div>

        {detail ? (
          <TaskDetail
            key={detailKey}
            task={detail}
            today={today}
            tz={tz}
            me={me}
            people={people}
            projectNames={projectNames}
            sectionNames={detail.space === space ? names : []}
            parentOptions={parentOptions}
            pending={pendingFamilies.has(`${detail.space}/${detail.parent ?? detail.id}`)}
            onToggleTask={toggle}
            onOpenTask={openTask}
            onPatchTask={patch}
            onAddSubtask={async (title) => {
              try {
                const child = await tasksApi.create({
                  space: detail.space,
                  parent: detail.id,
                  title,
                  tz,
                })
                list.adopt(child)
                tasksBus.emit({ type: 'changed' })
                return true
              } catch (err) {
                notify(errorMessage(err))
                return false
              }
            }}
            spaces={spaces}
            compact={compact}
            focusTitle={focusTitle && focusTitle.key === detailKey ? focusTitle.n : 0}
            onPatch={(change) => patch(detail, change)}
            onToggle={() => toggle(detail)}
            onMove={(toSpace) => move(detail, toSpace)}
            onDelete={() => setConfirmDelete(detail)}
            onClose={closeDetail}
          />
        ) : null}
      </div>

      {confirmDelete ? (
        <Dialog
          title="Delete this task?"
          onClose={() => setConfirmDelete(null)}
          testId="task-delete-dialog"
        >
          <p className="text-sm text-ink-soft">
            “{plainWikiLinks(confirmDelete.title)}” and its subtasks go to the space’s trash. Its
            history stays in Git.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              className={`${secondaryButton} h-9`}
              onClick={() => setConfirmDelete(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="task-delete-confirm"
              className={`${primaryButton} h-9`}
              onClick={() => remove(confirmDelete)}
            >
              Delete
            </button>
          </div>
        </Dialog>
      ) : null}

      {toast ? (
        <div
          role="status"
          data-testid="task-toast"
          className={`task-toast fixed left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-4 rounded-lg border border-ash bg-paper-raised px-4 py-2.5 text-sm text-ink shadow-float ${compact ? 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))]' : 'bottom-6'}`}
        >
          <span className="min-w-0 truncate">{toast.message}</span>
          {toast.undo ? (
            <button
              type="button"
              data-testid="task-undo"
              disabled={!!toast.family && pendingFamilies.has(toast.family)}
              onClick={toast.undo}
              className="shrink-0 font-semibold text-ember-strong hover:underline"
            >
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
      {tidy.overlays}
    </>
  )
}

/** A project's done tasks, collapsed until asked for. */
function ProjectDone({
  space,
  project,
  today,
  now,
  onOpen,
  onError,
}: {
  space: string
  project: string
  today: string
  now: Date
  onOpen: (task: TaskView) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [tasks, setTasks] = useState<TaskView[] | null>(null)
  const people = usePeople()
  const load = useCallback(() => {
    tasksApi.list({ status: 'done', space, project, limit: 100 }).then(setTasks, () => setTasks([]))
  }, [space, project])

  useEffect(() => {
    setTasks(null)
    if (open) load()
  }, [open, load])
  useTasksChanged(() => {
    if (open) load()
  })

  const reopen = (task: TaskView) => {
    setTasks((list) => list?.filter((t) => taskKey(t) !== taskKey(task)) ?? null)
    tasksApi.reopen(task.space, task.id).then(
      () => tasksBus.emit({ type: 'changed' }),
      (err: unknown) => {
        onError(errorMessage(err))
        load()
      },
    )
  }

  return (
    <section className="mt-8" data-testid="project-done">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wide text-ink-faint uppercase hover:text-ink-soft"
      >
        <Icon name="chevron" className={`size-3 transition-transform ${open ? 'rotate-90' : ''}`} />
        Done
      </button>
      {open ? (
        tasks === null ? null : tasks.length === 0 ? (
          <p className="mt-2 px-1 text-sm text-ink-faint">Nothing done here yet.</p>
        ) : (
          <ul data-list-card="" className={`${listCardClass} mt-2`}>
            {tasks.map((task) => (
              <TaskRow
                key={taskKey(task)}
                task={task}
                today={today}
                now={now}
                selected={false}
                leaving={false}
                showProject={false}
                people={people}
                onToggle={() => reopen(task)}
                onOpen={() => onOpen(task)}
                onSelect={() => {}}
              />
            ))}
          </ul>
        )
      ) : null}
    </section>
  )
}
