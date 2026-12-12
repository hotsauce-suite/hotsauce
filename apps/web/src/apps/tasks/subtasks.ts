import { useState } from 'react'
import { type TaskView, taskKey } from '../../api/tasks'
import { effectiveOrder } from './logic'

const STORAGE = 'hotsauce:task-expansion'

function remembered(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]')
    return new Set(
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [],
    )
  } catch {
    return new Set()
  }
}

export function useSubtaskExpansion() {
  const [expanded, setExpanded] = useState(remembered)
  const toggle = (task: TaskView) => {
    setExpanded((prior) => {
      const next = new Set(prior)
      const key = taskKey(task)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try {
        localStorage.setItem(STORAGE, JSON.stringify([...next].slice(-2000)))
      } catch {}
      return next
    })
  }
  return { expanded, toggle }
}

/** A dated child has its own date row; undated children stay with a visible parent. */
export function inlineSubtasks(task: TaskView, independentDates = false): TaskView[] {
  return (task.subtasks ?? [])
    .filter((child) => !independentDates || !child.due)
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b) || a.id.localeCompare(b.id))
}

export function familyRoots(tasks: TaskView[], independentDates = false): TaskView[] {
  const parents = new Set(tasks.filter((t) => !t.parent).map(taskKey))
  return tasks.filter(
    (task) =>
      !task.parent ||
      !parents.has(`${task.space}/${task.parent}`) ||
      (independentDates && !!task.due),
  )
}

export function visibleFamilyRows(
  tasks: TaskView[],
  expanded: ReadonlySet<string>,
  independentDates = false,
): TaskView[] {
  return tasks.flatMap((task) => [
    task,
    ...(expanded.has(taskKey(task)) ? inlineSubtasks(task, independentDates) : []),
  ])
}
