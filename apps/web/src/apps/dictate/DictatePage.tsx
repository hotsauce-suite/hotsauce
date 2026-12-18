import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { HotsauceApiError } from '../../api/client'
import {
  connectLink,
  type DictationDevice,
  type DictationSnippet,
  type DictationWords,
  dictationApi,
  type WordScope,
} from '../../api/dictation'
import { org, product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import { listCardClass } from '../../components/ListCard'
import { MAC_APP_SETTINGS } from '../../components/MacApp'
import {
  describePlan,
  IMPORT_ACCEPT,
  type ImportPlan,
  type ImportRow,
  MAX_IMPORT_BYTES,
  parseWordFile,
  planImport,
} from '../../lib/wordImport'
import { MeetingsPageHeader, primaryButton, secondaryButton } from '../meetings/components/common'
import { DictateModels } from './DictateModels'
import { DictateShortcuts } from './DictateShortcuts'
import { MacDictations } from './MacDictations'
import { openAppLink } from './openAppLink'
import { QuickDictatePad } from './QuickDictatePad'

const kbd =
  'rounded-md border border-ash-strong/70 bg-paper-raised px-1.5 py-0.5 font-mono text-[0.8em] text-ink shadow-[0_1px_0_var(--ash-strong)]'

type Connect =
  | { state: 'idle' }
  | { state: 'connecting' }
  | { state: 'opened'; link: string }
  | { state: 'failed'; message: string }

/**
 * `/dictate` on a computer, and `/dictate/mac` anywhere: inside the Mac app, this Mac's dictations
 * (docs/PLAN-dictations-page.md); connect this Mac, see connected Macs, edit the word lists. The
 * app's download is in Settings.
 */
export default function DictatePage() {
  const [devices, setDevices] = useState<DictationDevice[] | null>(null)
  const [words, setWords] = useState<DictationWords | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [connect, setConnect] = useState<Connect>({ state: 'idle' })

  // The sidebar links to this page's sections by hash; the router doesn't scroll to them.
  const { hash } = useLocation()
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash])

  const refreshDevices = useCallback(() => {
    dictationApi.devices().then(setDevices, (err: unknown) => setLoadError(messageOf(err)))
  }, [])

  useEffect(() => {
    document.title = `${product()} Dictate`
    refreshDevices()
    dictationApi.words().then(setWords, (err: unknown) => setLoadError(messageOf(err)))
  }, [refreshDevices])

  const onConnect = async () => {
    setConnect({ state: 'connecting' })
    try {
      const device = await dictationApi.connect(`Mac connected ${shortDate(new Date())}`)
      const link = connectLink(device.token, window.location.origin)
      setConnect({ state: 'opened', link })
      refreshDevices()
      // Opens the app if it's installed; if not, the browser does nothing and the code below
      // is the way in.
      openAppLink(link)
    } catch (err) {
      setConnect({ state: 'failed', message: messageOf(err) })
    }
  }

  const onRevoke = async (device: DictationDevice) => {
    try {
      await dictationApi.revoke(device.id)
      setDevices((list) => list?.filter((d) => d.id !== device.id) ?? null)
    } catch (err) {
      setLoadError(messageOf(err))
    }
  }

  return (
    <>
      <MeetingsPageHeader title="Dictate" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 pt-8 pb-24 md:px-8 md:pt-12">
          <QuickDictatePad />
          <MacDictations />
          <section id="get-it" aria-labelledby="dictate-title" className="dictate-hero">
            <div className="grid items-center gap-8 md:grid-cols-[1fr_auto]">
              <div>
                <p className="text-xs font-semibold tracking-[0.14em] text-ember uppercase">
                  Voice to text, for Mac
                </p>
                <h2
                  id="dictate-title"
                  className="mt-2 font-display text-[2.1rem] leading-[1.1] font-semibold tracking-tight text-ink md:text-[2.5rem]"
                >
                  Talk anywhere you can type.
                </h2>
                <p className="mt-3 max-w-[34rem] text-ink-soft">
                  Hold a key, say it the way you’d say it, let go. {product()} Dictate drops clean,
                  punctuated text wherever your cursor is: Slack, Mail, a doc, the terminal. The
                  “ums” go, “no wait, Wednesday” becomes Wednesday, and your team’s own words come
                  out spelled right.
                </p>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="dictate-connect"
                    onClick={() => void onConnect()}
                    disabled={connect.state === 'connecting'}
                    className={primaryButton}
                  >
                    <Icon name="mic" />
                    {connect.state === 'connecting' ? 'Connecting…' : 'Connect this Mac'}
                  </button>
                </div>
                <p className="mt-4 text-sm text-ink-soft" data-testid="dictate-get-app">
                  Don’t have the Mac app yet?{' '}
                  <Link
                    to={MAC_APP_SETTINGS}
                    data-testid="dictate-get-app-link"
                    className="font-medium text-ink underline decoration-ash-strong underline-offset-2 hover:decoration-ember"
                  >
                    Get it in Settings
                  </Link>
                  , then connect it here.
                </p>
                <p className="mt-2 text-sm text-ink-soft">
                  Not at your Mac?{' '}
                  <Link
                    to="/dictate/voice"
                    data-testid="dictate-voice-link"
                    className="font-medium text-ink underline decoration-ash-strong underline-offset-2 hover:decoration-ember"
                  >
                    Record a voice note here
                  </Link>{' '}
                  and {product()} writes it up for you.
                </p>
              </div>
              <Keycap />
            </div>

            <ol className="mt-8 grid gap-3 text-sm text-ink-soft sm:grid-cols-3">
              <Step n={1}>
                Hold <kbd className={kbd}>right ⌥ option</kbd>, speak, release.
              </Step>
              <Step n={2}>
                Double-tap <kbd className={kbd}>right ⌥</kbd> to talk hands-free; tap again to
                finish.
              </Step>
              <Step n={3}>
                <kbd className={kbd}>space</kbd> sends it with Return;{' '}
                <kbd className={kbd}>esc</kbd> throws it away.
              </Step>
            </ol>

            <ConnectStatus connect={connect} />
          </section>

          {loadError ? (
            <p role="alert" className="mt-8 rounded-lg bg-rust-wash px-3 py-2 text-sm text-ink">
              {loadError}
            </p>
          ) : null}

          <section id="devices" aria-labelledby="devices-title" className="mt-14">
            <SectionTitle id="devices-title" title="Connected Macs">
              Each Mac has its own key. It can dictate and read the word lists, and nothing else in{' '}
              {product()}. Disconnect a Mac you no longer use.
            </SectionTitle>
            <DeviceList devices={devices} onRevoke={(d) => void onRevoke(d)} />
          </section>

          <section id="words" aria-labelledby="words-title" className="mt-14">
            <SectionTitle id="words-title" title="Words">
              Names and terms {product()} should hear and spell exactly as written. Yours apply to
              your dictations; the team’s apply to everyone’s. Pick a word to add the ways it gets
              misheard (Rajeev for Rajiv), and Dictate writes those as the word.
            </SectionTitle>
            {words?.suggestions && words.suggestions.length > 0 ? (
              <WordSuggestions
                suggestions={words.suggestions}
                onAdd={async (word) => {
                  const res = await dictationApi.addWords('team', [word])
                  setWords((cur) => {
                    const next = withList(cur, 'team', res.words)
                    if (!next) return cur
                    return {
                      ...next,
                      suggestions: (cur?.suggestions ?? []).filter(
                        (s) => s.toLowerCase() !== word.toLowerCase(),
                      ),
                    }
                  })
                }}
                onDismiss={async (word) => {
                  setWords((cur) =>
                    cur
                      ? {
                          ...cur,
                          suggestions: (cur.suggestions ?? []).filter(
                            (s) => s.toLowerCase() !== word.toLowerCase(),
                          ),
                        }
                      : cur,
                  )
                  await dictationApi.dismissSuggestion(word).catch(() => {})
                }}
              />
            ) : null}
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <WordEditor
                scope="mine"
                title="My words"
                hint="Only you"
                words={words?.mine ?? null}
                heardAs={words?.heardAs?.mine ?? {}}
                onSaved={(list) => setWords((w) => withList(w, 'mine', list))}
                onHeardAsSaved={(heard) => setWords((w) => withHeard(w, 'mine', heard))}
              />
              <WordEditor
                scope="team"
                title="Team words"
                hint={org() ? `Everyone at ${org()}` : 'Everyone on the team'}
                words={words?.team ?? null}
                heardAs={words?.heardAs?.team ?? {}}
                onSaved={(list) => setWords((w) => withList(w, 'team', list))}
                onHeardAsSaved={(heard) => setWords((w) => withHeard(w, 'team', heard))}
              />
            </div>
          </section>

          <section id="snippets" aria-labelledby="snippets-title" className="mt-14">
            <SectionTitle id="snippets-title" title="Snippets">
              Say a short phrase and Dictate pastes the full text — links, addresses, or sign-offs.
              Use a distinct phrase like “my booking link” so it won’t fire by accident. Yours apply
              to your dictations; the team’s apply to everyone’s, and yours win on a clash.
            </SectionTitle>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <SnippetEditor
                scope="mine"
                title="My snippets"
                hint="Only you"
                snippets={words?.snippets?.mine ?? (words ? [] : null)}
                onSaved={(list) => setWords((w) => withSnippets(w, 'mine', list))}
              />
              <SnippetEditor
                scope="team"
                title="Team snippets"
                hint={org() ? `Everyone at ${org()}` : 'Everyone on the team'}
                snippets={words?.snippets?.team ?? (words ? [] : null)}
                onSaved={(list) => setWords((w) => withSnippets(w, 'team', list))}
              />
            </div>
          </section>

          <section id="models" aria-labelledby="models-title" className="mt-14">
            <SectionTitle id="models-title" title="Models">
              What hears you and what tidies your words. Your choice applies to your dictations
              only, on every Mac and in the browser.
            </SectionTitle>
            <DictateModels />
          </section>

          <section id="shortcut" aria-labelledby="shortcut-title" className="mt-14">
            <SectionTitle id="shortcut-title" title="Shortcut and sounds">
              The key that sends what you’ve said, and the sounds you hear. Yours only, in the
              browser and on every Mac.
            </SectionTitle>
            <DictateShortcuts />
          </section>

          <p className="mt-14 border-t border-ash/70 pt-4 text-xs leading-relaxed text-ink-faint">
            Needs macOS 14 or later. It asks for the microphone, for Accessibility so it can paste
            for you, for Location (Today’s weather) and for Notifications (meeting reminders). Audio
            is sent to {product()} to be transcribed and is never saved.
          </p>
        </div>
      </div>
    </>
  )
}

function WordSuggestions({
  suggestions,
  onAdd,
  onDismiss,
}: {
  suggestions: string[]
  onAdd: (word: string) => Promise<void>
  onDismiss: (word: string) => Promise<void>
}) {
  const [busyWord, setBusyWord] = useState<string | null>(null)
  return (
    <div
      data-testid="dictate-word-suggestions"
      className="mt-4 rounded-xl border border-ash bg-paper-raised/70 p-3.5"
    >
      <p className="text-xs font-semibold tracking-wide text-ink-faint uppercase">
        Suggested from your meetings &amp; calendar
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {suggestions.map((word) => {
          const busy = busyWord === word
          return (
            <span
              key={word}
              data-testid="dictate-suggestion-chip"
              className="inline-flex items-center gap-1 rounded-full border border-ash-strong bg-paper px-2.5 py-1 text-sm text-ink"
            >
              <span>{word}</span>
              <button
                type="button"
                disabled={busy}
                aria-label={`Add ${word} to team dictionary`}
                title="Add to Team words"
                onClick={() => {
                  setBusyWord(word)
                  void onAdd(word).finally(() => setBusyWord(null))
                }}
                className="ml-0.5 rounded-full p-0.5 text-moss hover:bg-paper-sunk disabled:opacity-50"
              >
                <Icon name="check" className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label={`Dismiss ${word}`}
                title="Dismiss"
                onClick={() => {
                  setBusyWord(word)
                  void onDismiss(word).finally(() => setBusyWord(null))
                }}
                className="rounded-full p-0.5 text-ink-faint hover:bg-paper-sunk hover:text-ink disabled:opacity-50"
              >
                <Icon name="close" className="size-3.5" />
              </button>
            </span>
          )
        })}
      </div>
    </div>
  )
}

function ConnectStatus({ connect }: { connect: Connect }) {
  const [copied, setCopied] = useState(false)
  if (connect.state === 'failed') {
    return (
      <p role="alert" className="mt-6 rounded-lg bg-rust-wash px-3 py-2 text-sm text-ink">
        Couldn’t connect: {connect.message}
      </p>
    )
  }
  if (connect.state !== 'opened') return null
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(connect.link)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div
      data-testid="dictate-connect-status"
      className="mt-6 rounded-xl border border-ash bg-paper-raised/70 p-4 text-sm"
    >
      <p className="flex items-center gap-2 font-medium text-ink">
        <Icon name="check" className="size-4 text-moss" />
        Opening {product()} on your Mac to finish connecting…
      </p>
      <p className="mt-2 text-ink-soft">
        Nothing happened? Install the app first, open it, choose{' '}
        <span className="font-medium text-ink">Paste connection code</span>, and paste this. It
        works once and only you should see it.
      </p>
      <div className="mt-3 flex items-stretch gap-2">
        <code
          data-testid="dictate-connect-code"
          className="min-w-0 flex-1 truncate rounded-lg bg-paper-sunk px-2.5 py-2 font-mono text-xs text-ink-soft"
        >
          {connect.link}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          className={`${secondaryButton} h-auto px-3`}
        >
          <Icon name="copy" />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}

function DeviceList({
  devices,
  onRevoke,
}: {
  devices: DictationDevice[] | null
  onRevoke: (device: DictationDevice) => void
}) {
  if (devices === null) return <p className="mt-4 text-sm text-ink-faint">Loading…</p>
  if (devices.length === 0) {
    return (
      <p data-testid="dictate-no-devices" className="mt-4 text-sm text-ink-faint">
        No Macs connected yet. Install the app, then press Connect this Mac.
      </p>
    )
  }
  return (
    <ul data-testid="dictate-devices" data-list-card="" className={`${listCardClass} mt-4`}>
      {devices.map((device) => (
        <li key={device.id} className="flex items-center gap-3 px-4 py-3">
          <Icon name="tab" className="size-4 shrink-0 text-ink-faint" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-ink">{device.name}</p>
            <p className="text-xs text-ink-faint">
              {device.lastUsedAt ? `Last used ${relative(device.lastUsedAt)}` : 'Not used yet'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRevoke(device)}
            aria-label={`Disconnect ${device.name}`}
            className="rounded-md px-2 py-1 text-sm text-ink-soft hover:bg-rust-wash hover:text-ember-strong"
          >
            Disconnect
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The word lists with one list replaced; a removed word's spellings go too, as on the server. */
function withList(
  words: DictationWords | null,
  scope: WordScope,
  list: string[],
): DictationWords | null {
  if (!words) return words
  const lists = words.heardAs ?? { mine: {}, team: {} }
  const kept = Object.fromEntries(
    Object.entries(lists[scope]).filter(([word]) => list.includes(word)),
  )
  return { ...words, [scope]: list, heardAs: { ...lists, [scope]: kept } }
}

/** The word lists with one word's heard-as spellings replaced. */
function withHeard(
  words: DictationWords | null,
  scope: WordScope,
  change: { word: string; heard: string[] },
): DictationWords | null {
  // A save that finished after its word was removed changes nothing.
  if (!words?.[scope].includes(change.word)) return words
  const lists = words.heardAs ?? { mine: {}, team: {} }
  const next = { ...lists[scope] }
  if (change.heard.length) next[change.word] = change.heard
  else delete next[change.word]
  return { ...words, heardAs: { ...lists, [scope]: next } }
}

export function WordEditor({
  scope,
  title,
  hint,
  words,
  onSaved,
  heardAs,
  onHeardAsSaved,
}: {
  scope: WordScope
  title: string
  hint: string
  words: string[] | null
  onSaved: (words: string[]) => void
  /** Each word's "also heard as" spellings; without it the list has none to edit. */
  heardAs?: Record<string, string[]>
  onHeardAsSaved?: (change: { word: string; heard: string[] }) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [imported, setImported] = useState<{ name: string; rows: ImportRow[] } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const save = async (next: string[]) => {
    setSaving(true)
    setError(null)
    try {
      const result = await dictationApi.setWords(scope, next)
      onSaved(result.words)
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const onAdd = async (event: FormEvent) => {
    event.preventDefault()
    const added = draft
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean)
    if (added.length === 0 || !words) return
    // A spelling Dictate already writes as another word would stop being written as it.
    const owner = Object.entries(heardAs ?? {}).find(([, heard]) =>
      heard.some((h) => added.some((a) => a.toLowerCase() === h.toLowerCase())),
    )
    if (owner) {
      const [word, heard] = owner
      const clash = heard.find((h) => added.some((a) => a.toLowerCase() === h.toLowerCase()))
      setError(`“${clash}” is written as ${word} now: remove it from ${word}’s spellings first`)
      return
    }
    if (await save([...words, ...added])) setDraft('')
  }

  // Word list imports (docs/PLAN-dictate-polish.md R16–R18): read the file, show what it would
  // change, and save only when asked.
  const onFile = async (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = ''
    if (!file) return
    setError(null)
    setImported(null)
    if (file.size > MAX_IMPORT_BYTES) {
      setError('That file is too big for a word list.')
      return
    }
    try {
      setImported({ name: file.name, rows: parseWordFile(file.name, await file.text()) })
    } catch (err) {
      setError(`${messageOf(err)}. A word list is one word per line, or a CSV, TSV or JSON file.`)
    }
  }

  const plan = imported && words ? planImport(imported.rows, words, heardAs ?? {}) : null

  const onImport = async (rows: ImportRow[]) => {
    setSaving(true)
    setError(null)
    try {
      // Planned again against the lists as they are now: a teammate may have changed them.
      const fresh = await dictationApi.words()
      const next = planImport(rows, fresh[scope], fresh.heardAs?.[scope] ?? {})
      // Adds only: nothing already on the list is replaced or removed (R18).
      const saved = next.add.length
        ? (await dictationApi.addWords(scope, next.add)).words
        : fresh[scope]
      onSaved(saved)
      for (const [word, heard] of Object.entries(fresh.heardAs?.[scope] ?? {})) {
        if (!next.heardAs[word]) onHeardAsSaved?.({ word, heard })
      }
      for (const [word, heard] of Object.entries(next.heardAs)) {
        const result = await dictationApi.setHeardAs(scope, word, heard)
        onHeardAsSaved?.({ word, heard: result.heard })
      }
      setImported(null)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      data-testid={`dictate-words-${scope}`}
      className="rounded-xl border border-ash bg-paper-raised/60 p-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="font-display text-base font-semibold text-ink">{title}</h4>
        <span className="text-xs text-ink-faint">{hint}</span>
      </div>
      {words === null ? (
        <p className="mt-3 text-sm text-ink-faint">Loading…</p>
      ) : (
        <ul className="mt-3 flex min-h-8 flex-wrap gap-1.5">
          {words.length === 0 ? (
            <li className="text-sm text-ink-faint">None yet.</li>
          ) : (
            words.map((word) => (
              <li
                key={word}
                className={`inline-flex items-center gap-1 rounded-full border bg-paper px-2.5 py-0.5 text-sm text-ink ${open === word ? 'border-ember' : 'border-ash'}`}
              >
                {heardAs ? (
                  <button
                    type="button"
                    aria-expanded={open === word}
                    aria-label={`${word}: also heard as`}
                    onClick={() => setOpen(open === word ? null : word)}
                    className="rounded hover:text-ember-strong"
                  >
                    {word}
                    {heardAs[word]?.length ? (
                      <span className="ml-1 text-xs text-ink-faint">
                        ← {heardAs[word]?.join(', ')}
                      </span>
                    ) : null}
                  </button>
                ) : (
                  word
                )}
                <button
                  type="button"
                  aria-label={`Remove ${word}`}
                  disabled={saving}
                  onClick={() => {
                    if (open === word) setOpen(null)
                    void save(words.filter((w) => w !== word))
                  }}
                  className="-mr-1 rounded-full p-0.5 text-ink-faint hover:text-ember-strong"
                >
                  <Icon name="close" className="size-3" />
                </button>
              </li>
            ))
          )}
        </ul>
      )}
      {heardAs && open && words?.includes(open) ? (
        <HeardAsEditor
          key={open}
          scope={scope}
          word={open}
          heard={heardAs[open] ?? []}
          onSaved={(heard) => onHeardAsSaved?.({ word: open, heard })}
          onClose={() => setOpen(null)}
        />
      ) : null}
      <form onSubmit={(e) => void onAdd(e)} className="mt-3 flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={`Add to ${title.toLowerCase()}`}
          placeholder="Add a word or name"
          maxLength={200}
          className="h-9 min-w-0 flex-1 rounded-lg border border-ash bg-paper px-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-ember"
        />
        <button
          type="submit"
          disabled={saving || draft.trim() === '' || words === null}
          className={`${secondaryButton} h-9 px-3`}
        >
          Add
        </button>
        {heardAs ? (
          <>
            <button
              type="button"
              disabled={saving || words === null}
              onClick={() => fileInput.current?.click()}
              title="Add the words from a CSV, TSV, text or JSON file, such as a Wispr Flow or Aqua Voice export"
              className={`${secondaryButton} h-9 px-3`}
            >
              Import…
            </button>
            <input
              ref={fileInput}
              type="file"
              accept={IMPORT_ACCEPT}
              aria-label={`Import a word list into ${title.toLowerCase()}`}
              className="hidden"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </>
        ) : null}
      </form>
      {imported && plan ? (
        <ImportPreview
          scope={scope}
          name={imported.name}
          plan={plan}
          heardAs={heardAs ?? {}}
          saving={saving}
          onImport={() => void onImport(imported.rows)}
          onCancel={() => setImported(null)}
        />
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-ember-strong">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** What a word list file would add, shown before anything is saved (R18). */
function ImportPreview({
  scope,
  name,
  plan,
  heardAs,
  saving,
  onImport,
  onCancel,
}: {
  scope: WordScope
  name: string
  plan: ImportPlan
  heardAs: Record<string, string[]>
  saving: boolean
  onImport: () => void
  onCancel: () => void
}) {
  const spellings = Object.entries(plan.heardAs).flatMap(([word, heard]) =>
    heard.filter((h) => !heardAs[word]?.includes(h)).map((h) => `${h} → ${word}`),
  )
  const changes = plan.add.length > 0 || spellings.length > 0
  const some = (list: string[]) =>
    list.length > 40
      ? `${list.slice(0, 40).join(', ')} and ${list.length - 40} more`
      : list.join(', ')
  return (
    <div
      data-testid={`dictate-import-${scope}`}
      className="mt-3 rounded-lg border border-ash bg-paper p-3 text-sm text-ink"
    >
      <p>
        <strong className="break-all">{name}</strong>: {describePlan(plan)}
      </p>
      {plan.add.length ? (
        <p className="mt-2 text-xs text-ink-soft">
          <span className="font-medium text-ink">New:</span> {some(plan.add)}
        </p>
      ) : null}
      {spellings.length ? (
        <p className="mt-1 text-xs text-ink-soft">
          <span className="font-medium text-ink">Also heard as:</span> {some(spellings)}
        </p>
      ) : null}
      {plan.already.length ? (
        <p className="mt-1 text-xs text-ink-faint">Already there: {some(plan.already)}</p>
      ) : null}
      {plan.skipped.length ? (
        <details className="mt-1 text-xs text-ink-faint">
          <summary className="cursor-pointer">Left out ({plan.skipped.length})</summary>
          <ul className="mt-1 list-disc pl-4">
            {plan.skipped.slice(0, 50).map((s) => (
              <li key={`${s.entry}:${s.reason}`}>
                {s.entry}: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <div className="mt-3 flex gap-2">
        {changes ? (
          <button
            type="button"
            disabled={saving}
            onClick={onImport}
            className={`${primaryButton} h-8 px-3`}
          >
            {plan.add.length ? 'Add them' : 'Add the spellings'}
          </button>
        ) : null}
        <button type="button" onClick={onCancel} className={`${secondaryButton} h-8 px-3`}>
          {changes ? 'Cancel' : 'Close'}
        </button>
      </div>
    </div>
  )
}

/** One word's "also heard as" spellings: Dictate writes each of them as the word. */
function HeardAsEditor({
  scope,
  word,
  heard,
  onSaved,
  onClose,
}: {
  scope: WordScope
  word: string
  heard: string[]
  onSaved: (heard: string[]) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async (next: string[]) => {
    setSaving(true)
    setError(null)
    try {
      const result = await dictationApi.setHeardAs(scope, word, next)
      onSaved(result.heard)
      return true
    } catch (err) {
      setError(messageOf(err))
      return false
    } finally {
      setSaving(false)
    }
  }

  const onAdd = async (event: FormEvent) => {
    event.preventDefault()
    const added = draft
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean)
    if (added.length === 0) return
    if (await save([...heard, ...added])) setDraft('')
  }

  return (
    <div
      data-testid={`dictate-heard-as-${scope}`}
      className="mt-3 rounded-lg border border-ash bg-paper p-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm text-ink">
          When Dictate hears one of these, it writes <strong>{word}</strong>
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-full p-0.5 text-ink-faint hover:text-ember-strong"
        >
          <Icon name="close" className="size-3" />
        </button>
      </div>
      <ul className="mt-2 flex min-h-7 flex-wrap gap-1.5">
        {heard.length === 0 ? (
          <li className="text-xs text-ink-faint">None yet.</li>
        ) : (
          heard.map((h) => (
            <li
              key={h}
              className="inline-flex items-center gap-1 rounded-full border border-ash bg-paper-raised px-2 py-0.5 text-xs text-ink"
            >
              {h}
              <button
                type="button"
                aria-label={`Remove ${h}`}
                disabled={saving}
                onClick={() => void save(heard.filter((x) => x !== h))}
                className="-mr-1 rounded-full p-0.5 text-ink-faint hover:text-ember-strong"
              >
                <Icon name="close" className="size-3" />
              </button>
            </li>
          ))
        )}
      </ul>
      <form onSubmit={(e) => void onAdd(e)} className="mt-2 flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label={`Also heard as, for ${word}`}
          placeholder="How it gets misheard"
          maxLength={200}
          className="h-8 min-w-0 flex-1 rounded-lg border border-ash bg-paper-raised px-2.5 text-sm text-ink placeholder:text-ink-faint focus:border-ember"
        />
        <button
          type="submit"
          disabled={saving || draft.trim() === ''}
          className={`${secondaryButton} h-8 px-3`}
        >
          Add
        </button>
      </form>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-ember-strong">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function withSnippets(
  words: DictationWords | null,
  scope: WordScope,
  list: DictationSnippet[],
): DictationWords | null {
  if (!words) return null
  const current = words.snippets ?? { mine: [], team: [] }
  return { ...words, snippets: { ...current, [scope]: list } }
}

const MAX_SNIPPETS = 100

function validateSnippet(trigger: string, expansion: string): string | null {
  if (!trigger || !expansion) return 'Enter both a trigger phrase and replacement text.'
  if (/[<>]/.test(trigger)) return 'Trigger phrases cannot contain < or >.'
  return null
}

export function SnippetEditor({
  scope,
  title,
  hint,
  snippets,
  onSaved,
}: {
  scope: WordScope
  title: string
  hint: string
  snippets: DictationSnippet[] | null
  onSaved: (snippets: DictationSnippet[]) => void
}) {
  const [trigger, setTrigger] = useState('')
  const [expansion, setExpansion] = useState('')
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editTrigger, setEditTrigger] = useState('')
  const [editExpansion, setEditExpansion] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const editInputRef = useRef<HTMLInputElement | null>(null)
  const editButtons = useRef<Map<string, HTMLButtonElement>>(new Map())

  useEffect(() => {
    if (editingKey !== null) editInputRef.current?.focus()
  }, [editingKey])

  const latestList = async (): Promise<DictationSnippet[]> => {
    try {
      const fresh = await dictationApi.words()
      return fresh.snippets?.[scope] ?? snippets ?? []
    } catch {
      return snippets ?? []
    }
  }

  const save = async (next: DictationSnippet[], target: 'add' | 'edit' = 'add') => {
    setSaving(true)
    setError(null)
    setEditError(null)
    try {
      const result = await dictationApi.setSnippets(scope, next)
      onSaved(result.snippets)
      return true
    } catch (err) {
      const msg = messageOf(err)
      if (target === 'edit') setEditError(msg)
      else setError(msg)
      return false
    } finally {
      setSaving(false)
    }
  }

  const onAdd = async (event: FormEvent) => {
    event.preventDefault()
    if (!snippets) return
    const cleanTrigger = trigger.replace(/\s+/g, ' ').trim()
    const cleanExpansion = expansion.replace(/\r\n/g, '\n').trim()
    const invalid = validateSnippet(cleanTrigger, cleanExpansion)
    if (invalid) {
      setError(invalid)
      return
    }
    setSaving(true)
    setError(null)
    const current = await latestList()
    if (current.some((s) => s.trigger.toLowerCase() === cleanTrigger.toLowerCase())) {
      setSaving(false)
      setError(`“${cleanTrigger}” is already in this snippet list.`)
      return
    }
    if (current.length >= MAX_SNIPPETS) {
      setSaving(false)
      setError(`Up to ${MAX_SNIPPETS} snippets fit in each list. Remove one to add another.`)
      return
    }
    if (await save([...current, { trigger: cleanTrigger, expansion: cleanExpansion }], 'add')) {
      setTrigger('')
      setExpansion('')
    }
  }

  const startEdit = (item: DictationSnippet) => {
    setError(null)
    setEditError(null)
    setEditingKey(item.trigger.toLowerCase())
    setEditTrigger(item.trigger)
    setEditExpansion(item.expansion)
  }

  const cancelEdit = (restoreKey?: string) => {
    const key = restoreKey ?? editingKey
    setEditingKey(null)
    setEditError(null)
    if (key) {
      requestAnimationFrame(() => editButtons.current.get(key)?.focus())
    }
  }

  const onSaveEdit = async (event: FormEvent) => {
    event.preventDefault()
    if (editingKey === null || !snippets) return
    const cleanTrigger = editTrigger.replace(/\s+/g, ' ').trim()
    const cleanExpansion = editExpansion.replace(/\r\n/g, '\n').trim()
    const invalid = validateSnippet(cleanTrigger, cleanExpansion)
    if (invalid) {
      setEditError(invalid)
      return
    }
    setSaving(true)
    setEditError(null)
    const current = await latestList()
    const nextKey = cleanTrigger.toLowerCase()
    if (
      current.some(
        (s) => s.trigger.toLowerCase() !== editingKey && s.trigger.toLowerCase() === nextKey,
      )
    ) {
      setSaving(false)
      setEditError(`“${cleanTrigger}” is already in this snippet list.`)
      return
    }
    const found = current.some((s) => s.trigger.toLowerCase() === editingKey)
    const next = found
      ? current.map((s) =>
          s.trigger.toLowerCase() === editingKey
            ? { trigger: cleanTrigger, expansion: cleanExpansion }
            : s,
        )
      : [...current, { trigger: cleanTrigger, expansion: cleanExpansion }]
    if (await save(next, 'edit')) {
      cancelEdit(nextKey)
    }
  }

  const onRemove = async (triggerToRemove: string) => {
    if (!snippets) return
    const key = triggerToRemove.toLowerCase()
    setSaving(true)
    setError(null)
    const current = await latestList()
    const next = current.filter((s) => s.trigger.toLowerCase() !== key)
    if (await save(next, 'add')) {
      if (editingKey === key) setEditingKey(null)
    }
  }

  return (
    <div
      data-testid={`dictate-snippets-${scope}`}
      className="flex flex-col rounded-xl border border-ash bg-paper-raised/60 p-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="font-display text-base font-semibold text-ink">{title}</h4>
        <span className="text-xs text-ink-faint">{hint}</span>
      </div>
      <form onSubmit={(e) => void onAdd(e)} className="mt-3 space-y-2">
        <input
          type="text"
          value={trigger}
          onChange={(e) => setTrigger(e.target.value)}
          disabled={snippets === null || saving}
          maxLength={80}
          placeholder="When I say… (e.g. my booking link)"
          aria-label={`Trigger phrase for ${title}`}
          className="h-9 w-full rounded-lg border border-ash-strong bg-paper-raised px-3 text-sm"
        />
        <textarea
          value={expansion}
          onChange={(e) => setExpansion(e.target.value)}
          disabled={snippets === null || saving}
          maxLength={2000}
          rows={2}
          placeholder="Paste this text…"
          aria-label={`Replacement text for ${title}`}
          className="w-full rounded-lg border border-ash-strong bg-paper-raised px-3 py-2 text-sm"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={snippets === null || saving || !trigger.trim() || !expansion.trim()}
            className={`${secondaryButton} h-8 px-3`}
          >
            Add snippet
          </button>
        </div>
      </form>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-ember-strong">
          {error}
        </p>
      ) : null}
      {snippets === null ? (
        <p className="mt-3 text-xs text-ink-faint">Loading…</p>
      ) : snippets.length === 0 ? (
        <p className="mt-3 text-xs text-ink-faint">None yet.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {snippets.map((item) => {
            const key = item.trigger.toLowerCase()
            return (
              <li key={key} className="rounded-lg border border-ash bg-paper/70 p-2.5 text-sm">
                {editingKey === key ? (
                  <form
                    onSubmit={(e) => void onSaveEdit(e)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        cancelEdit()
                      }
                    }}
                    className="space-y-2"
                  >
                    <input
                      ref={editInputRef}
                      type="text"
                      value={editTrigger}
                      onChange={(e) => setEditTrigger(e.target.value)}
                      disabled={saving}
                      maxLength={80}
                      aria-label="Edit trigger phrase"
                      className="h-8 w-full rounded-md border border-ash-strong bg-paper-raised px-2.5 text-sm"
                    />
                    <textarea
                      value={editExpansion}
                      onChange={(e) => setEditExpansion(e.target.value)}
                      disabled={saving}
                      maxLength={2000}
                      rows={2}
                      aria-label="Edit replacement text"
                      className="w-full rounded-md border border-ash-strong bg-paper-raised px-2.5 py-1.5 text-sm"
                    />
                    {editError ? (
                      <p role="alert" className="text-xs text-ember-strong">
                        {editError}
                      </p>
                    ) : null}
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => cancelEdit()}
                        disabled={saving}
                        className={`${secondaryButton} h-7 px-2.5 text-xs`}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={saving || !editTrigger.trim() || !editExpansion.trim()}
                        className={`${primaryButton} h-7 px-2.5 text-xs`}
                      >
                        Save
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-medium text-ink">“{item.trigger}”</p>
                      <p className="mt-0.5 break-words text-xs whitespace-pre-wrap text-ink-soft">
                        {item.expansion}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        ref={(el) => {
                          if (el) editButtons.current.set(key, el)
                          else editButtons.current.delete(key)
                        }}
                        type="button"
                        aria-label={`Edit snippet ${item.trigger}`}
                        onClick={() => startEdit(item)}
                        disabled={saving}
                        className="rounded p-1.5 text-ink-faint hover:bg-paper-sunk hover:text-ink"
                      >
                        <Icon name="pencil" className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove snippet ${item.trigger}`}
                        onClick={() => void onRemove(item.trigger)}
                        disabled={saving}
                        className="rounded p-1.5 text-ink-faint hover:bg-paper-sunk hover:text-ember-strong"
                      >
                        <Icon name="close" className="size-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function SectionTitle({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: React.ReactNode
}) {
  return (
    <>
      <h3 id={id} className="font-display text-xl font-semibold tracking-tight text-ink">
        {title}
      </h3>
      <p className="mt-1 max-w-[38rem] text-sm text-ink-soft">{children}</p>
    </>
  )
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 rounded-xl border border-ash/80 bg-paper-raised/50 p-3 leading-relaxed">
      <span className="font-display text-lg leading-none font-semibold text-ember">{n}</span>
      <span>{children}</span>
    </li>
  )
}

/** The hero's picture: the key you hold, warming while it listens. */
function Keycap() {
  return (
    <div aria-hidden="true" className="dictate-keycap mx-auto hidden md:block">
      <div className="dictate-keycap-glow" />
      <div className="dictate-keycap-face">
        <span className="font-display text-[2.6rem] leading-none text-ink">⌥</span>
        <span className="mt-2 text-[0.7rem] font-medium tracking-[0.12em] text-ink-faint uppercase">
          right option
        </span>
      </div>
      <div className="dictate-pill">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <span key={i} style={{ animationDelay: `${i * 90}ms` }} />
        ))}
      </div>
    </div>
  )
}

function messageOf(err: unknown): string {
  if (err instanceof HotsauceApiError) return err.message
  return err instanceof Error ? err.message : 'Something went wrong'
}

function shortDate(d: Date): string {
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function relative(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
