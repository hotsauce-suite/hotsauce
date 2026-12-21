import { useEffect, useRef, useState } from 'react'
import { type DictationCustomMode, dictationApi } from '../../api/dictation'
import { useConfirm } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { primaryButton, secondaryButton } from '../meetings/components/common'

const BASE_MODE_LABELS: Record<DictationCustomMode['baseMode'], string> = {
  clean: 'Clean up',
  literal: 'Literal',
  voice: 'Write it out',
}

const MAX_APPS = 30

const POPULAR_APPS = [
  'Cursor',
  'Visual Studio Code',
  'Xcode',
  'Terminal',
  'Slack',
  'Messages',
  'Mail',
  'Gmail',
  'Superhuman',
  'Notion',
  'Linear',
  'Figma',
  'Notes',
]

function emptyDraft(): DictationCustomMode {
  return {
    id: '',
    name: '',
    baseMode: 'clean',
    instructions: '',
    apps: [],
    enabled: true,
  }
}

/**
 * Reusable per-app Dictation Modes (Coding, Email, Chat, and custom modes) in Settings → Dictate.
 * Stored in the member's personal Git space and auto-matched on the Mac by active app.
 */
export function DictateModesSection() {
  const [modes, setModes] = useState<DictationCustomMode[]>([])
  const [defaults, setDefaults] = useState<DictationCustomMode[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | 'new' | null>(null)
  const [draft, setDraft] = useState<DictationCustomMode>(emptyDraft)
  const [appInput, setAppInput] = useState('')
  const noticeTimerRef = useRef<number | null>(null)
  const { confirm, dialog: confirmDialog } = useConfirm()

  const showNotice = (text: string) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    setNotice(text)
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null)
      noticeTimerRef.current = null
    }, 2500)
  }

  useEffect(() => {
    let alive = true
    dictationApi.modes().then(
      (res) => {
        if (!alive) return
        setModes(res.modes)
        setDefaults(res.defaults)
        setLoadError(false)
        setLoading(false)
      },
      () => {
        if (!alive) return
        setLoadError(true)
        setLoading(false)
      },
    )
    return () => {
      alive = false
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const persist = async (next: DictationCustomMode[], message = 'Saved') => {
    setSaving(true)
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setNotice(null)
    try {
      const res = await dictationApi.setModes(next)
      setModes(res.modes)
      setDefaults(res.defaults)
      showNotice(message)
      return true
    } catch {
      showNotice('Couldn’t save modes right now. Try again.')
      return false
    } finally {
      setSaving(false)
    }
  }

  const startNew = () => {
    setDraft(emptyDraft())
    setAppInput('')
    setEditingId('new')
  }

  const startEdit = (mode: DictationCustomMode) => {
    setDraft({ ...mode, apps: [...mode.apps] })
    setAppInput('')
    setEditingId(mode.id)
  }

  const toggleEnabled = (id: string) => {
    const next = modes.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m))
    void persist(next)
  }

  const removeMode = (id: string) => {
    const next = modes.filter((m) => m.id !== id)
    if (editingId === id) setEditingId(null)
    void persist(next, 'Removed')
  }

  const addAppToDraft = (raw: string) => {
    const cleaned = raw.replace(/[\r\n<>]/g, '').trim()
    if (!cleaned) return
    if (draft.apps.some((a) => a.toLowerCase() === cleaned.toLowerCase())) return
    if (draft.apps.length >= MAX_APPS) return
    setDraft((cur) => ({ ...cur, apps: [...cur.apps, cleaned] }))
  }

  const toggleAppInDraft = (app: string) => {
    const exists = draft.apps.some((a) => a.toLowerCase() === app.toLowerCase())
    if (exists) {
      setDraft((cur) => ({
        ...cur,
        apps: cur.apps.filter((a) => a.toLowerCase() !== app.toLowerCase()),
      }))
    } else {
      addAppToDraft(app)
    }
  }

  const saveDraft = async () => {
    const name = draft.name.replace(/[\r\n<>]/g, '').trim()
    if (!name) return
    const pendingApp = appInput.replace(/[\r\n<>]/g, '').trim()
    const apps =
      pendingApp &&
      draft.apps.length < MAX_APPS &&
      !draft.apps.some((a) => a.toLowerCase() === pendingApp.toLowerCase())
        ? [...draft.apps, pendingApp]
        : draft.apps
    const item: DictationCustomMode = {
      ...draft,
      id: draft.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      instructions: draft.instructions.trim(),
      apps,
    }
    const next =
      editingId === 'new' ? [...modes, item] : modes.map((m) => (m.id === editingId ? item : m))
    const ok = await persist(next)
    if (ok) {
      setEditingId(null)
      setAppInput('')
    }
  }

  const resetStarters = async () => {
    if (defaults.length === 0) return
    const ok = await confirm({
      title: 'Reset starter modes?',
      message:
        'This replaces your current per-app modes with the default Coding, Email, and Chat starters.',
      confirmLabel: 'Reset',
      danger: true,
    })
    if (!ok) return
    setEditingId(null)
    void persist(
      defaults.map((d) => ({ ...d, apps: [...d.apps] })),
      'Restored starter modes',
    )
  }

  if (loadError) {
    return (
      <div data-testid="dictate-modes-section" className="p-4 text-sm text-ember-strong">
        Couldn’t load your per-app modes right now. Reload the page to try again.
      </div>
    )
  }

  return (
    <div data-testid="dictate-modes-section" className="divide-y divide-ash/70">
      {loading ? (
        <p className="p-4 text-sm text-ink-faint">Loading modes…</p>
      ) : modes.length === 0 && editingId === null ? (
        <p className="p-4 text-sm text-ink-soft">
          No per-app modes yet. Add one or restore the Coding, Email, and Chat starters.
        </p>
      ) : (
        modes.map((mode) => (
          <div key={mode.id} data-testid="dictate-mode-row" className="p-4">
            {editingId === mode.id ? (
              <ModeEditor
                draft={draft}
                appInput={appInput}
                saving={saving}
                onChange={setDraft}
                onAppInput={setAppInput}
                onAddApp={addAppToDraft}
                onToggleApp={toggleAppInDraft}
                onSave={() => void saveDraft()}
                onCancel={() => setEditingId(null)}
              />
            ) : (
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={mode.enabled}
                        disabled={saving}
                        aria-label={`Enable ${mode.name} mode`}
                        onChange={() => toggleEnabled(mode.id)}
                        className="size-4 accent-ember"
                      />
                      <span
                        className={`text-sm font-semibold ${mode.enabled ? 'text-ink' : 'text-ink-faint line-through'}`}
                      >
                        {mode.name}
                      </span>
                    </label>
                    <span className="rounded-full border border-ash bg-paper-sunk px-2 py-0.5 text-xs text-ink-soft">
                      {BASE_MODE_LABELS[mode.baseMode]}
                    </span>
                  </div>
                  {mode.instructions ? (
                    <p className="mt-1 text-sm text-ink-soft">{mode.instructions}</p>
                  ) : null}
                  {mode.apps.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {mode.apps.map((app) => (
                        <span
                          key={app}
                          className="rounded-md bg-paper-sunk px-2 py-0.5 text-xs text-ink-soft"
                        >
                          {app}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-ink-faint">No apps assigned yet.</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    aria-label={`Edit ${mode.name} mode`}
                    disabled={saving}
                    onClick={() => startEdit(mode)}
                    className="rounded-md px-2 py-1 text-xs text-ink-soft underline hover:bg-paper-sunk hover:text-ink"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${mode.name} mode`}
                    disabled={saving}
                    onClick={() => removeMode(mode.id)}
                    className="rounded-md px-2 py-1 text-xs text-ink-soft underline hover:bg-paper-sunk hover:text-ember-strong"
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}
          </div>
        ))
      )}

      {editingId === 'new' ? (
        <div className="p-4">
          <ModeEditor
            draft={draft}
            appInput={appInput}
            saving={saving}
            onChange={setDraft}
            onAppInput={setAppInput}
            onAddApp={addAppToDraft}
            onToggleApp={toggleAppInDraft}
            onSave={() => void saveDraft()}
            onCancel={() => setEditingId(null)}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-testid="dictate-mode-add"
            disabled={loading || saving || editingId !== null || modes.length >= 20}
            onClick={startNew}
            className={`${secondaryButton} h-9`}
          >
            <Icon name="plus" />
            New mode
          </button>
          {defaults.length > 0 ? (
            <button
              type="button"
              data-testid="dictate-mode-reset"
              disabled={loading || saving}
              onClick={() => void resetStarters()}
              className="rounded-md px-2 py-1 text-xs text-ink-soft underline hover:text-ink"
            >
              Reset starters
            </button>
          ) : null}
        </div>
        {notice ? (
          <span role="status" aria-live="polite" className="text-xs text-ink-soft">
            {notice}
          </span>
        ) : null}
      </div>
      {confirmDialog}
    </div>
  )
}

function ModeEditor({
  draft,
  appInput,
  saving,
  onChange,
  onAppInput,
  onAddApp,
  onToggleApp,
  onSave,
  onCancel,
}: {
  draft: DictationCustomMode
  appInput: string
  saving: boolean
  onChange: (next: DictationCustomMode) => void
  onAppInput: (next: string) => void
  onAddApp: (app: string) => void
  onToggleApp: (app: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div data-testid="dictate-mode-editor" className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs font-medium text-ink-soft">
          Mode name
          <input
            data-testid="dictate-mode-name"
            value={draft.name}
            maxLength={60}
            placeholder="e.g. Coding, Client email, Standup"
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
            className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-3 text-sm text-ink focus:border-ember focus:outline-none"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-ink-soft">
          Base style
          <select
            data-testid="dictate-mode-base"
            value={draft.baseMode}
            onChange={(e) =>
              onChange({ ...draft, baseMode: e.target.value as DictationCustomMode['baseMode'] })
            }
            className="h-9 rounded-lg border border-ash-strong bg-paper-raised px-3 text-sm text-ink focus:border-ember focus:outline-none"
          >
            <option value="clean">Clean up</option>
            <option value="literal">Literal</option>
            <option value="voice">Write it out</option>
          </select>
        </label>
      </div>

      <label className="flex flex-col gap-1 text-xs font-medium text-ink-soft">
        Instructions (plain English)
        <textarea
          data-testid="dictate-mode-instructions"
          rows={2}
          maxLength={1000}
          value={draft.instructions}
          placeholder="Example: Keep file names and technical terms exact. Use bullet points when I list three or more items."
          onChange={(e) => onChange({ ...draft, instructions: e.target.value })}
          className="w-full rounded-lg border border-ash-strong bg-paper-raised p-2.5 text-sm text-ink focus:border-ember focus:outline-none"
        />
      </label>

      <div className="space-y-2">
        <p className="text-xs font-medium text-ink-soft">Mac apps that activate this mode</p>
        {draft.apps.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {draft.apps.map((app) => (
              <span
                key={app}
                className="inline-flex items-center gap-1 rounded-full border border-ember/40 bg-ember-wash/40 px-2.5 py-0.5 text-xs text-ink"
              >
                {app}
                <button
                  type="button"
                  aria-label={`Remove ${app}`}
                  onClick={() => onToggleApp(app)}
                  className="px-0.5 text-ink-soft hover:text-ember-strong"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-1">
          {POPULAR_APPS.filter(
            (app) => !draft.apps.some((a) => a.toLowerCase() === app.toLowerCase()),
          ).map((app) => (
            <button
              key={app}
              type="button"
              onClick={() => onAddApp(app)}
              className="rounded-full border border-ash bg-paper-sunk px-2.5 py-1 text-xs text-ink-soft hover:border-ember hover:text-ink"
            >
              + {app}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            data-testid="dictate-mode-app-input"
            aria-label="Mac app name"
            value={appInput}
            maxLength={120}
            placeholder="Add any Mac app name (e.g. Arc, Notion)"
            onChange={(e) => onAppInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onAddApp(appInput)
                onAppInput('')
              }
            }}
            className="h-9 min-w-0 flex-1 rounded-lg border border-ash-strong bg-paper-raised px-3 text-sm text-ink focus:border-ember focus:outline-none"
          />
          <button
            type="button"
            disabled={!appInput.trim() || draft.apps.length >= MAX_APPS}
            onClick={() => {
              onAddApp(appInput)
              onAppInput('')
            }}
            className={`${secondaryButton} h-9`}
          >
            Add
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          data-testid="dictate-mode-save"
          disabled={saving || draft.name.replace(/[\r\n<>]/g, '').trim() === ''}
          onClick={onSave}
          className={`${primaryButton} h-9`}
        >
          {saving ? 'Saving…' : 'Save mode'}
        </button>
        <button type="button" onClick={onCancel} className={`${secondaryButton} h-9`}>
          Cancel
        </button>
      </div>
    </div>
  )
}
