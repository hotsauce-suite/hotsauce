import { useCallback, useEffect, useRef, useState } from 'react'
import { type SectionChange, type SectionState, tasksApi } from '../../api/tasks'
import { errorMessage, useTasksChanged } from './useTaskList'

const empty: SectionState = { sections: [], layout: 'list', revision: null }
export function useSections(space: string, project: string, notify: (message: string) => void) {
  const scope = JSON.stringify([space, project])
  const [snapshot, set] = useState({ scope: '', data: empty })
  const state = snapshot.scope === scope ? snapshot.data : empty
  const serial = useRef(0)
  const load = useCallback(() => {
    const id = ++serial.current
    if (!space) return
    tasksApi.sections(space, project).then(
      (data) => {
        if (id === serial.current) set({ scope, data })
      },
      (err) => {
        if (id === serial.current) notify(errorMessage(err))
      },
    )
  }, [space, project, scope, notify])
  useEffect(() => {
    load()
    return () => {
      serial.current++
    }
  }, [load])
  useTasksChanged(load)
  const save = useCallback(
    async (change: SectionChange) => {
      const id = ++serial.current
      try {
        const data = await tasksApi.saveSections(space, project, {
          ...change,
          revision: state.revision,
        })
        if (id === serial.current) set({ scope, data })
        return true
      } catch (err) {
        notify(errorMessage(err))
        if (id === serial.current) load()
        return false
      }
    },
    [space, project, state.revision, scope, load, notify],
  )
  useEffect(() => {
    if (!space) return
    const switchLayout = (event: Event) => {
      const layout = (event as CustomEvent<unknown>).detail
      if (layout === 'list' || layout === 'board') void save({ layout })
    }
    window.addEventListener('hotsauce:task-layout', switchLayout)
    return () => window.removeEventListener('hotsauce:task-layout', switchLayout)
  }, [space, save])
  return { ...state, save }
}

const button = 'rounded-md px-2 py-1 text-sm text-ink-soft hover:bg-paper-sunk hover:text-ink'
export function SectionToolbar({
  board,
  save,
  names,
}: {
  board: boolean
  save: (change: SectionChange) => Promise<boolean>
  names: string[]
}) {
  const [adding, setAdding] = useState(false)
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-lg border border-ash bg-paper-sunk p-0.5">
        {(['list', 'board'] as const).map((layout) => (
          <button
            type="button"
            key={layout}
            aria-pressed={board === (layout === 'board')}
            className={
              button +
              ' aria-pressed:bg-paper-raised aria-pressed:font-semibold aria-pressed:shadow-sm'
            }
            onClick={() => void save({ layout })}
          >
            {layout === 'board' ? 'Board' : 'List'}
          </button>
        ))}
      </div>
      {adding ? (
        <NameForm
          onCancel={() => setAdding(false)}
          onSave={async (value) => {
            if (await save({ sections: [...names, value] })) setAdding(false)
          }}
        />
      ) : (
        <button type="button" className={`${button} ml-auto`} onClick={() => setAdding(true)}>
          Add section
        </button>
      )}
    </div>
  )
}

function NameForm({
  initial = '',
  onCancel,
  onSave,
}: {
  initial?: string
  onCancel: () => void
  onSave: (value: string) => Promise<void>
}) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.select(), [])
  return (
    <form
      className="flex min-w-0 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        if (value.trim() === initial) onCancel()
        else if (value.trim()) void onSave(value.trim())
      }}
    >
      <input
        ref={ref}
        className="min-w-0 flex-1 rounded-lg border border-ash bg-paper px-2 py-1 text-sm"
        aria-label="Section name"
        placeholder="Section name"
        maxLength={200}
        required
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel()
        }}
      />
      <button type="submit" className={button}>
        Save
      </button>
      <button type="button" onClick={onCancel} className={button}>
        Cancel
      </button>
    </form>
  )
}

export function SectionHeading({
  name,
  count,
  names,
  save,
  board,
}: {
  name: string
  count: number
  names: string[]
  save: (change: SectionChange) => Promise<boolean>
  board: boolean
}) {
  const [editing, setEditing] = useState(false)
  const index = names.indexOf(name)
  const move = (by: number) => {
    const sections = names.filter((n) => n !== name)
    sections.splice(index + by, 0, name)
    void save({ sections })
  }
  if (editing)
    return (
      <NameForm
        initial={name}
        onCancel={() => setEditing(false)}
        onSave={async (to) => {
          if (await save({ sections: names.map((n) => (n === name ? to : n)), from: name, to }))
            setEditing(false)
        }}
      />
    )
  return (
    <div className="relative mb-2 flex items-center gap-2 px-1">
      <h2
        draggable={board && !!name}
        onDragStart={(e) => e.dataTransfer.setData('text/x-task-column', name)}
        className={`min-w-0 truncate text-sm font-semibold ${board && name ? 'cursor-grab' : ''}`}
      >
        {name || 'No section'}
      </h2>
      <span className="text-xs text-ink-faint">{count}</span>
      {name && (
        <details className="ml-auto">
          <summary aria-label={`Manage ${name}`} className={`${button} cursor-pointer list-none`}>
            •••
          </summary>
          <div className="absolute right-0 z-20 grid min-w-36 rounded-lg border border-ash bg-paper-raised p-1 shadow-lg">
            <button type="button" className={button} onClick={() => setEditing(true)}>
              Rename
            </button>
            {index > 0 && (
              <button type="button" className={button} onClick={() => move(-1)}>
                Move {board ? 'left' : 'up'}
              </button>
            )}
            {index < names.length - 1 && (
              <button type="button" className={button} onClick={() => move(1)}>
                Move {board ? 'right' : 'down'}
              </button>
            )}
            <button
              type="button"
              className={button}
              onClick={() => {
                if (window.confirm('Delete this section? Its tasks will move to No section.'))
                  void save({ sections: names.filter((n) => n !== name), from: name, to: null })
              }}
            >
              Delete section
            </button>
          </div>
        </details>
      )}
    </div>
  )
}
