import { normalizeRecurrence, plainWikiLinks } from '@hotsauce/format'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation } from 'react-router'
import type { Priority, TaskPatch, TaskPerson, TaskView } from '../../api/tasks'
import { Conversation, commentIdFromHash } from '../../components/comments/Conversation'
import { useComments } from '../../components/comments/useComments'
import { DatePicker } from '../../components/DatePicker'
import { AttachmentChips, FilePicker } from '../../components/FilePicker'
import { useFocusTrap } from '../../components/focusTrap'
import { Icon } from '../../components/Icon'
import { LinkField } from '../../components/LinkField'
import { Mentions } from '../../components/Mentions'
import { MenuItem } from '../../components/Menu'
import { MoreMenu } from '../../components/PageHeader'
import type { TextBox } from '../../hooks/useLinkPicker'
import { useWikiLinks } from '../../hooks/useWikiLinks'
import { meetingUrl } from '../../lib/paths'
import { dueWords, orderForMove } from './logic'
import { TaskList } from './TaskList'

export interface TaskDetailProps {
  task: TaskView
  today: string
  tz: string
  me: string | undefined
  people: readonly TaskPerson[]
  /** Project names in the task's space, for the project combobox. */
  projectNames: string[]
  sectionNames?: string[]
  spaces: { personal: string | null; team: string | null }
  compact: boolean
  /** Bumped to put the cursor in the title (the `e` shortcut); 0 unless meant for this task. */
  focusTitle: number
  pending?: boolean
  parentOptions?: TaskView[]
  onToggleTask?: (task: TaskView) => void
  onOpenTask?: (task: TaskView) => void
  onPatchTask?: (task: TaskView, patch: TaskPatch) => void
  onAddSubtask?: (title: string) => Promise<boolean>
  onPatch: (patch: TaskPatch) => void
  onToggle: () => void
  onMove: (toSpace: string) => void
  onDelete: () => void
  onClose: () => void
}

const PRIORITY_LABEL: Record<Priority, string> = {
  1: 'P1',
  2: 'P2',
  3: 'P3',
  4: 'None',
}

const field = 'text-[0.72rem] font-semibold tracking-wide text-ink-faint uppercase'
const control =
  'h-9 w-full rounded-lg border border-ash bg-paper-raised px-2.5 text-sm text-ink placeholder:text-ink-faint hover:border-ash-strong focus:border-ember focus:outline-none disabled:opacity-60'

function Row({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={field}>
          {label}
        </label>
      ) : (
        <span className={field}>{label}</span>
      )}
      {children}
    </div>
  )
}

/**
 * The task's detail (ARCHITECTURE §12.5): every field saves on change by PATCH; text fields
 * (title, notes, repeat, project) on blur. A side panel on wide screens, a bottom sheet on
 * phones.
 */
export function TaskDetail(props: TaskDetailProps) {
  const { task } = props
  const id = useId()
  const location = useLocation()
  // Team tasks have a conversation (docs/PLAN-comments.md); a personal task has none.
  const conversation = useComments(task.space, task.path, task.space === props.spaces.team)
  const links = useWikiLinks({ space: task.space, path: task.path })
  const titleRef = useRef<TextBox>(null)
  // Escape blurs the title to leave it; that blur must not save what was typed.
  const discardTitle = useRef(false)
  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes)
  const [picking, setPicking] = useState(false)
  const [recur, setRecur] = useState(task.recur ?? '')
  const [recurError, setRecurError] = useState<string | null>(null)
  const [project, setProject] = useState(task.project ?? '')
  const [label, setLabel] = useState('')
  const [childTitle, setChildTitle] = useState('')
  const [addingChild, setAddingChild] = useState(false)
  const children = task.subtasks ?? []

  // Adopt the server's values when another edit (or a teammate) changes them, unless the member
  // is typing in that field right now.
  const key = `${task.space}/${task.id}`
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sync on the task's identity or content.
  useEffect(() => {
    const active = document.activeElement
    const editing = (el: string) => active instanceof HTMLElement && active.dataset.field === el
    if (!editing('title')) setTitle(task.title)
    if (!editing('notes')) setNotes(task.notes)
    if (!editing('recur')) {
      setRecur(task.recur ?? '')
      setRecurError(null)
    }
    if (!editing('project')) setProject(task.project ?? '')
  }, [key, task.title, task.notes, task.recur, task.project])

  useEffect(() => {
    if (props.focusTitle > 0) {
      titleRef.current?.focus()
      titleRef.current?.select()
    }
  }, [props.focusTitle])

  const saveTitle = () => {
    if (discardTitle.current) {
      discardTitle.current = false
      return
    }
    const next = title.replace(/\s+/g, ' ').trim()
    if (!next) {
      setTitle(task.title)
      return
    }
    if (next !== task.title) props.onPatch({ title: next, baseBlobOid: task.blobOid })
  }
  const saveNotes = () => {
    if (notes !== task.notes) props.onPatch({ notes, baseBlobOid: task.blobOid })
  }
  const saveRecur = () => {
    const text = recur.trim()
    if (!text) {
      setRecurError(null)
      if (task.recur) props.onPatch({ recur: null })
      return
    }
    const rule = normalizeRecurrence(text)
    if (!rule) {
      setRecurError('Try “every week”, “every monday, thursday” or “every 2 days”.')
      return
    }
    setRecurError(null)
    setRecur(rule)
    if (rule !== task.recur) props.onPatch({ recur: rule })
  }
  const saveProject = () => {
    const next = project.trim()
    if (next !== (task.project ?? '')) props.onPatch({ project: next || null })
  }

  const date = task.due ? task.due.slice(0, 10) : ''
  const time = task.due && task.due.length > 10 ? task.due.slice(11, 16) : ''
  const setDue = (nextDate: string, nextTime: string) => {
    if (!nextDate) {
      props.onPatch({ due: null })
      return
    }
    const due = nextTime ? `${nextDate}T${nextTime}` : nextDate
    props.onPatch(nextTime ? { due, tz: task.tz ?? props.tz } : { due })
  }

  const addLabel = () => {
    const next = label.trim().replace(/^@/, '').toLowerCase()
    setLabel('')
    if (next && !task.labels.includes(next)) props.onPatch({ labels: [...task.labels, next] })
  }

  const inPersonal = task.space === props.spaces.personal
  const others = props.people.filter((p) => p.email !== props.me)
  const source = task.source
  const done = task.status === 'done'

  const body = (
    <div data-testid="task-detail" data-key={key} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-ash/70 px-4 py-3">
        {/* biome-ignore lint/a11y/useSemanticElements: a round, priority-colored checkbox. */}
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={done ? 'Reopen' : 'Complete'}
          disabled={props.pending}
          data-priority={task.priority}
          data-testid="detail-check"
          onClick={props.onToggle}
          className="task-check mt-0"
        >
          <Icon name="check" className="size-3" />
        </button>
        <LinkField
          fieldRef={titleRef}
          links={links}
          aria-label="Title"
          data-field="title"
          data-testid="detail-title"
          value={title}
          onChange={setTitle}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              discardTitle.current = true
              setTitle(task.title)
              e.currentTarget.blur()
            }
          }}
          wrapperClassName="min-w-0 flex-1"
          className={`rounded-md bg-transparent py-1.5 font-display text-[1.25rem] leading-snug font-semibold tracking-tight text-ink focus:outline-none ${done ? 'line-through decoration-ash-strong' : ''}`}
        />
        {/* Delete is in More, the same on every page of one thing (requirement 26). */}
        <MoreMenu testId="task-more">
          {(close) => (
            <MenuItem
              icon="trash"
              danger
              testId="detail-delete"
              onSelect={() => {
                close()
                props.onDelete()
              }}
            >
              Delete task
            </MenuItem>
          )}
        </MoreMenu>
        <button
          type="button"
          aria-label="Close"
          data-testid="detail-close"
          onClick={props.onClose}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-ink-faint hover:bg-paper-sunk hover:text-ink"
        >
          <Icon name="close" className="size-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-6">
        <LinkField
          multiline
          links={links}
          aria-label="Notes"
          data-field="notes"
          data-testid="detail-notes"
          value={notes}
          placeholder="Notes"
          rows={4}
          onChange={setNotes}
          onBlur={saveNotes}
          className="resize-y rounded-lg border border-ash bg-paper-raised px-3 py-2 text-sm leading-relaxed text-ink placeholder:text-ink-faint focus:border-ember focus:outline-none"
        />
        <div className="-mt-2 flex flex-wrap items-center gap-2">
          <AttachmentChips text={notes} />
          <button
            type="button"
            data-testid="detail-attach"
            onClick={() => setPicking(true)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-ink-soft hover:bg-paper-sunk hover:text-ink"
          >
            <Icon name="paperclip" className="size-3.5" />
            Attach a file
          </button>
        </div>
        {picking ? (
          <FilePicker
            targetSpace={task.space}
            onClose={() => setPicking(false)}
            onPick={(a) => {
              setPicking(false)
              const trimmed = notes.replace(/\s+$/, '')
              const next = trimmed ? `${trimmed}\n${a.markdown}` : a.markdown
              setNotes(next)
              props.onPatch({ notes: next, baseBlobOid: task.blobOid })
            }}
          />
        ) : null}

        <Row label="Due">
          <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
            <DatePicker
              label="Due date"
              testId="detail-date"
              value={date}
              today={props.today}
              onChange={(next) => setDue(next, time)}
              className={control}
            />
            <input
              type="time"
              aria-label="Due time"
              data-testid="detail-time"
              value={time}
              disabled={!date}
              onChange={(e) => setDue(date, e.target.value)}
              className={`${control} min-w-0`}
            />
          </div>
          {task.due ? (
            <p className="flex items-center justify-between text-xs text-ink-faint">
              <span>{dueWords(task.due, props.today)}</span>
              <button
                type="button"
                onClick={() => props.onPatch({ due: null })}
                className="text-ink-soft hover:text-ember-strong"
              >
                Clear
              </button>
            </p>
          ) : null}
        </Row>

        <Row label="Repeat" htmlFor={`${id}-recur`}>
          <input
            id={`${id}-recur`}
            data-field="recur"
            data-testid="detail-recur"
            value={recur}
            placeholder="every week"
            onChange={(e) => setRecur(e.target.value)}
            onBlur={saveRecur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            aria-invalid={recurError ? true : undefined}
            className={control}
          />
          <p className={`text-xs ${recurError ? 'text-ember-strong' : 'text-ink-faint'}`}>
            {recurError ?? 'every day, every weekday, every monday, every 2 weeks, every month'}
          </p>
        </Row>

        <Row label="Priority">
          <div role="radiogroup" aria-label="Priority" className="flex gap-1.5">
            {([1, 2, 3, 4] as const).map((p) => (
              // biome-ignore lint/a11y/useSemanticElements: a row of flag buttons.
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={task.priority === p}
                data-testid={`detail-priority-${p}`}
                onClick={() => p !== task.priority && props.onPatch({ priority: p })}
                className={`inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border text-sm ${
                  task.priority === p
                    ? 'border-ember bg-ember-wash text-ink'
                    : 'border-ash text-ink-soft hover:border-ash-strong'
                }`}
              >
                <span
                  className="size-2 rounded-full"
                  style={{ background: `var(--task-p${p})` }}
                  aria-hidden="true"
                />
                {PRIORITY_LABEL[p]}
              </button>
            ))}
          </div>
        </Row>

        <Row label="Project" htmlFor={`${id}-project`}>
          <input
            id={`${id}-project`}
            list={`${id}-projects`}
            data-field="project"
            data-testid="detail-project"
            disabled={!!task.parent}
            value={project}
            placeholder="No project"
            onChange={(e) => setProject(e.target.value)}
            onBlur={saveProject}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className={control}
          />
          <datalist id={`${id}-projects`}>
            {props.projectNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Row>

        <Row label="Section" htmlFor={`${id}-section`}>
          <input
            key={key + (task.section ?? '')}
            id={`${id}-section`}
            disabled={!!task.parent}
            list={`${id}-sections`}
            defaultValue={task.section ?? ''}
            placeholder="No section"
            className={control}
            maxLength={200}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const section = e.target.value.trim() || null
              if (section !== (task.section ?? null)) props.onPatch({ section })
            }}
          />
          <datalist id={`${id}-sections`}>
            {props.sectionNames?.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </Row>
        <Row label="Parent task" htmlFor={`${id}-parent`}>
          <select
            id={`${id}-parent`}
            aria-label="Parent task"
            className={control}
            value={task.parent ?? ''}
            disabled={children.length > 0}
            onChange={(event) => props.onPatch({ parent: event.target.value || null })}
          >
            <option value="">No parent</option>
            {task.parent && !(props.parentOptions ?? []).some((t) => t.id === task.parent) ? (
              <option value={task.parent}>Current parent</option>
            ) : null}
            {(props.parentOptions ?? [])
              .filter(
                (t) =>
                  t.id !== task.id && !t.parent && (t.status === 'open' || t.id === task.parent),
              )
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {plainWikiLinks(t.title)}
                </option>
              ))}
          </select>
          {task.parent ? (
            <Link
              className="text-xs text-ember-strong hover:underline"
              to={`/tasks/item/${task.space}/${task.parent}`}
            >
              Open parent task
            </Link>
          ) : null}
          {children.length ? (
            <p className="text-xs text-ink-faint">
              Make its subtasks separate tasks before adding a parent.
            </p>
          ) : null}
          {task.parent ? (
            <p className="text-xs text-ink-faint">Project and section follow the parent task.</p>
          ) : null}
        </Row>
        {!task.parent ? (
          <Row
            label={`Subtasks · ${children.filter((t) => t.status === 'done').length}/${children.length}`}
          >
            {children.length ? (
              <TaskList
                label={`Subtasks of ${plainWikiLinks(task.title)}`}
                tasks={children}
                today={props.today}
                now={new Date()}
                selectedKey={null}
                leaving={new Set()}
                pendingFamilies={props.pending ? new Set([`${task.space}/${task.id}`]) : new Set()}
                showProject={false}
                people={props.people}
                onSelect={() => {}}
                onToggle={(child) => props.onToggleTask?.(child)}
                onOpen={(child) => props.onOpenTask?.(child)}
                onReorder={(from, to) => {
                  const child = children[from]
                  const order = orderForMove(children, from, to)
                  if (child && order !== null) props.onPatchTask?.(child, { order })
                }}
              />
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!childTitle.trim() || addingChild || !props.onAddSubtask) return
                setAddingChild(true)
                try {
                  if (await props.onAddSubtask(childTitle.trim())) setChildTitle('')
                } finally {
                  setAddingChild(false)
                }
              }}
            >
              <input
                aria-label="New subtask"
                className={control}
                placeholder="Add a subtask"
                value={childTitle}
                onChange={(event) => setChildTitle(event.target.value)}
                disabled={task.status === 'done' || addingChild}
              />
              <button
                type="submit"
                className="rounded-lg px-3 text-sm font-semibold text-ember-strong disabled:opacity-50"
                disabled={task.status === 'done' || addingChild || !childTitle.trim()}
              >
                Add
              </button>
            </form>
            {task.status === 'done' ? (
              <p className="text-xs text-ink-faint">Reopen the task to add a subtask.</p>
            ) : null}
          </Row>
        ) : null}
        <Row label="Labels" htmlFor={`${id}-label`}>
          <div className="flex flex-wrap items-center gap-1.5">
            {task.labels.map((l) => (
              <span key={l} className="task-chip" data-testid="detail-label">
                @{l}
                <button
                  type="button"
                  aria-label={`Remove label ${l}`}
                  onClick={() => props.onPatch({ labels: task.labels.filter((x) => x !== l) })}
                  className="text-ink-faint hover:text-ember-strong"
                >
                  <Icon name="close" className="size-2.5" />
                </button>
              </span>
            ))}
            <input
              id={`${id}-label`}
              data-testid="detail-label-input"
              value={label}
              placeholder="Add a label"
              onChange={(e) => setLabel(e.target.value)}
              onBlur={addLabel}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault()
                  addLabel()
                }
              }}
              className="h-7 min-w-24 flex-1 rounded-md bg-transparent px-1 text-sm text-ink placeholder:text-ink-faint focus:outline-none"
            />
          </div>
        </Row>

        <Row label="Assignee" htmlFor={`${id}-assignee`}>
          <select
            id={`${id}-assignee`}
            data-testid="detail-assignee"
            value={task.assignee ?? ''}
            onChange={(e) => props.onPatch({ assignee: e.target.value || null })}
            className={control}
          >
            <option value="">Unassigned</option>
            {props.me ? <option value={props.me}>Me</option> : null}
            {others.map((p) => (
              <option key={p.email} value={p.email} disabled={inPersonal}>
                {p.name}
              </option>
            ))}
          </select>
          {inPersonal ? (
            <p className="text-xs text-ink-faint">Move it to Team to assign it to someone else.</p>
          ) : null}
        </Row>

        {props.spaces.personal && props.spaces.team ? (
          <Row label="Space">
            <div role="radiogroup" aria-label="Space" className="clips-tabs self-start">
              {[
                { name: props.spaces.personal, label: 'Personal' },
                { name: props.spaces.team, label: 'Team' },
              ].map((s) => (
                // biome-ignore lint/a11y/useSemanticElements: a segmented control.
                <button
                  key={s.name}
                  type="button"
                  role="radio"
                  aria-checked={task.space === s.name}
                  data-testid={`detail-space-${s.label.toLowerCase()}`}
                  disabled={
                    !!task.parent ||
                    children.length > 0 ||
                    (s.name === props.spaces.personal &&
                      !!task.assignee &&
                      task.assignee !== props.me)
                  }
                  onClick={async () => {
                    const to = s.name as string
                    if (task.space === to) return
                    if (await links.allowText(`${task.title}\n${task.notes}`, to).catch(() => true))
                      props.onMove(to)
                  }}
                  className="disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {s.label}
                </button>
              ))}
            </div>
            {task.parent || children.length ? (
              <p className="text-xs text-ink-faint">
                Make the subtasks separate tasks before changing space.
              </p>
            ) : null}
          </Row>
        ) : null}

        {source && source.kind !== 'manual' ? (
          <Row label="From">
            {source.kind === 'meeting' && source.space && source.path ? (
              <Link
                data-testid="detail-source"
                to={`${meetingUrl(source.space, source.path)}${source.line ? `#L${source.line}` : ''}`}
                className="flex items-center gap-2 text-sm text-ink underline decoration-ash-strong underline-offset-2 hover:decoration-ember"
              >
                <Icon name="calendar" className="size-3.5 text-ink-faint" />
                {source.text ? `A meeting: “${plainWikiLinks(source.text)}”` : 'A meeting note'}
              </Link>
            ) : (
              <p data-testid="detail-source" className="text-sm text-ink-soft">
                {source.kind === 'voice'
                  ? 'Ramble (voice)'
                  : source.kind === 'import'
                    ? `Imported from ${source.from === 'todoist' ? 'Todoist' : (source.from ?? 'elsewhere')}`
                    : 'An AI tool'}
              </p>
            )}
          </Row>
        ) : null}

        {conversation.canComment ? (
          <div className="border-t border-ash/70 pt-4">
            <Conversation
              conversation={conversation}
              links={links}
              focusId={commentIdFromHash(location.hash)}
              dense
            />
          </div>
        ) : null}

        {links.dialogs}
        <Mentions space={task.space} path={task.path} className="mt-0" />

        <p className="text-xs text-ink-faint">
          Added {new Date(task.created).toLocaleDateString(undefined, { dateStyle: 'medium' })}
          {task.createdBy !== props.me ? ` by ${task.createdBy}` : ''}
          {task.completed
            ? ` · Done ${new Date(task.completed).toLocaleDateString(undefined, { dateStyle: 'medium' })}`
            : ''}
        </p>
      </div>
    </div>
  )

  const sheetRef = useRef<HTMLDivElement>(null)
  useFocusTrap(sheetRef, { active: props.compact, onEscape: props.onClose })

  if (props.compact) {
    // On the body: the shell's main column is its own stacking context, under the tab bar.
    return createPortal(
      <div className="fixed inset-0 z-50 flex flex-col justify-end">
        <button
          type="button"
          aria-label="Close task"
          tabIndex={-1}
          onClick={props.onClose}
          className="flex-1 cursor-default bg-paper-sunk/60 backdrop-blur-[1px]"
        />
        <div
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          aria-label="Task"
          className="task-sheet flex max-h-[85dvh] min-h-[50dvh] flex-col rounded-t-2xl border-t border-ash bg-paper pb-[env(safe-area-inset-bottom)] shadow-float outline-none"
        >
          <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ash-strong/70" aria-hidden="true" />
          {body}
        </div>
      </div>,
      document.body,
    )
  }

  return (
    <aside
      aria-label="Task"
      className="side-pane flex h-full w-[var(--panel-width)] shrink-0 flex-col border-l border-ash bg-paper/70"
    >
      {body}
    </aside>
  )
}
