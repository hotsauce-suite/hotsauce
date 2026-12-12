import { describe, expect, it } from 'vitest'
import type { TaskView } from '../../api/tasks'
import { familyRoots, inlineSubtasks, visibleFamilyRows } from './subtasks'
import { applyFamilyChange } from './useTaskList'

const task = (id: string, extra: Partial<TaskView> = {}): TaskView => ({
  id,
  space: 'team',
  title: id,
  path: `tasks/${id}.md`,
  blobOid: 'oid',
  notes: '',
  status: 'open',
  priority: 4,
  due: null,
  dueAt: null,
  tz: null,
  recur: null,
  project: 'Launch',
  section: null,
  labels: [],
  assignee: null,
  createdBy: 'ada@example.test',
  created: '2026-12-12T12:00:00Z',
  completed: null,
  completedBy: null,
  order: null,
  source: null,
  mine: true,
  ...extra,
})

describe('task families in filtered views', () => {
  it('keeps independently dated children in date views, and undated children under a visible parent once', () => {
    const undated = task('undated', { parent: 'parent' })
    const dated = task('dated', { parent: 'parent', due: '2026-12-12' })
    const parent = task('parent', { due: '2026-12-12', subtasks: [undated, dated] })
    expect(familyRoots([parent, undated, dated]).map((t) => t.id)).toEqual(['parent'])
    const roots = familyRoots([parent, undated, dated], true)
    expect(roots.map((t) => t.id)).toEqual(['parent', 'dated'])
    expect(inlineSubtasks(parent, true).map((t) => t.id)).toEqual(['undated'])
    expect(visibleFamilyRows(roots, new Set(['team/parent']), true).map((t) => t.id)).toEqual([
      'parent',
      'undated',
      'dated',
    ])
    expect(familyRoots([dated], true)).toEqual([dated])
  })

  it('updates nested progress and flat date rows together, and deletes the entire family optimistically', () => {
    const child = task('child', { parent: 'parent' })
    const parent = task('parent', { subtasks: [child] })
    const done = { ...child, status: 'done' as const }
    const changed = applyFamilyChange([parent, child], 'team/child', done)
    expect(changed[0]?.subtasks?.[0]?.status).toBe('done')
    expect(changed[1]?.status).toBe('done')
    expect(applyFamilyChange(changed, 'team/parent', null)).toEqual([])
    const detached = applyFamilyChange(changed, 'team/child', { ...child, parent: null })
    expect(detached[0]?.subtasks).toEqual([])
  })
})
