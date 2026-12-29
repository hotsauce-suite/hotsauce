import { useEffect, useRef, useState } from 'react'
import { aiLimitText, request } from '../../api/client'
import type { PersonSummary } from '../../api/people'

type State = {
  allowed: boolean
  enabled: boolean
  checked: number
  paused?: boolean
  busy?: boolean
  unavailable?: boolean
  failed?: boolean
  done?: boolean
  found?: boolean
}
function research(action: 'enable' | 'disable' | 'status' | 'next') {
  return request<State>('/api/people/enrichment', { method: 'POST', json: { action } })
}
const button =
  'rounded-md border border-ash px-3 py-1.5 text-sm text-ink hover:bg-paper-sunk disabled:opacity-50'

export function Enrichment({ reload }: { reload: () => void }) {
  const [state, set] = useState<State>()
  const [busy, lock] = useState(false)
  const [message, show] = useState('')
  const seq = useRef(0)
  async function run(action: 'enable' | 'disable' | 'status' | 'next') {
    const id = ++seq.current
    lock(true)
    show('')
    try {
      let result = action === 'next' ? undefined : await research(action)
      if (id !== seq.current) return
      if (result) set(result)
      if (action === 'disable') {
        reload()
        return
      }
      if (result && (!result.enabled || !result.allowed)) return
      for (let i = 0; i < 3; i++) {
        if (id !== seq.current || document.hidden) return
        show('Checking work profiles…')
        result = await research('next')
        if (id !== seq.current) return
        set(result)
        if (result.found) reload()
        if (result.unavailable) {
          show('Web research isn’t reachable right now. Try again later.')
          return
        }
        if (result.failed) {
          show('One check didn’t finish. That person is tried again tomorrow.')
          return
        }
        if (result.busy) {
          show('Another check is already running. Try again in a minute.')
          return
        }
        if (result.paused) {
          show('Research paused. Check your assistant allowance or try again later.')
          return
        }
        if (result.done) {
          show('No more eligible profiles to check right now.')
          return
        }
        show('Batch complete.')
      }
    } catch (err) {
      if (id === seq.current)
        show(
          aiLimitText(err) ??
            'Couldn’t check research settings or update profiles. Reload to retry.',
        )
    } finally {
      if (id === seq.current) lock(false)
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: only start one batch per directory visit.
  useEffect(() => {
    void run('status')
    return () => {
      seq.current++
    }
  }, [])
  return (
    <details className="mb-3 text-xs text-ink-soft">
      <summary className="cursor-pointer py-1 font-medium">
        Automatic enrichment · {state?.enabled && state.allowed ? 'Web + local' : 'Local'}
      </summary>
      <div className="mt-1 space-y-2 rounded-lg border border-ash bg-paper-raised p-3 leading-relaxed">
        <p>
          People fills gaps from About, attendee details and matching work domains. Saved profile
          fields take priority.
        </p>
        <p>
          Optional web research sends full names and work domains of external contacts from past
          meetings to Anthropic for public searches. It checks up to three profiles per directory
          visit, revisits them after 90 days and uses your assistant allowance. Suggestions are
          private.
        </p>
        {state && !state.allowed && (
          <p>
            To allow web research, an admin must configure Anthropic, set a monthly limit and enable
            research in Organization → AI.
          </p>
        )}
        {state && (state.allowed || state.enabled) && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={button}
              disabled={busy && !state.enabled}
              onClick={() => void run(state.enabled ? 'disable' : 'enable')}
            >
              {state.enabled ? 'Turn off and clear suggestions' : 'Enable web research'}
            </button>
            {state.enabled && state.allowed && (
              <>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => void run('next')}
                >
                  Check next 3
                </button>
                <span>{state.checked} checked in 90 days</span>
              </>
            )}
          </div>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  )
}

const labels = { role: 'Role', organization: 'Company', location: 'Location' }
const fields = ['role', 'organization', 'location'] as const
export function DirectoryFacts({ person: p }: { person: PersonSummary }) {
  const text = [
    ...fields.map(
      (k) =>
        p.profile?.[k] ||
        p.inferred?.[k] ||
        p.research?.facts[k]?.value ||
        (k === 'organization' ? p.domainCompany : null),
    ),
    ...(p.profile?.tags ?? []),
  ]
    .filter(Boolean)
    .join(' · ')
  return text ? <span className="ml-2 text-xs font-normal text-ink-soft">{text}</span> : null
}
export function WebFacts({ person }: { person: PersonSummary }) {
  const research = person.research
  if (!research) return null
  return (
    <div className="space-y-2 rounded-lg border border-ash p-3 text-sm text-ink">
      <h2 className="font-medium">Suggested from the web</h2>
      {fields.map((k) => {
        const fact = research.facts[k]
        return fact && !person.profile?.[k] && !person.inferred?.[k] ? (
          <div key={k} className="flex flex-wrap items-baseline gap-2">
            <span className="text-ink-soft">{labels[k]}</span>
            <span>{fact.value}</span>
            <a
              className="text-xs text-ember-strong hover:underline"
              href={fact.url}
              target="_blank"
              rel="noreferrer"
            >
              {new URL(fact.url).hostname} ↗
            </a>
          </div>
        ) : null
      })}
      <p className="text-xs text-ink-soft">
        Private · Name and work domain matched · Checked{' '}
        {new Date(research.checked).toLocaleDateString()}. Verify before sharing.
      </p>
    </div>
  )
}
