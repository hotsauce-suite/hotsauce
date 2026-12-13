import { Link } from 'react-router'
import type { EnvelopeView, SignerView } from '../../api/sign'
import { Icon } from '../../components/Icon'
import { primaryButton, secondaryButton } from '../meetings/components/common'
import { STATUS_LABEL, when } from './SignPage'

/** Where a sent or declined envelope stands, person by person, with new links for the sender. */
export function Progress({
  env,
  mine,
  busy,
  onLink,
  onFix,
}: {
  env: EnvelopeView
  mine: (email: string | undefined) => boolean
  busy: boolean
  onLink: (signer: SignerView, email: boolean) => void
  onFix: (signer: SignerView) => void
}) {
  const decliner = env.signerList.find((s) => s.status === 'declined')
  const isSender = mine(env.createdBy)
  return (
    <section
      className="flex flex-col gap-3 rounded-xl bg-paper-raised p-4 ring-1 ring-ash"
      aria-label="Who has signed"
      data-testid="sign-progress"
    >
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-paper-sunk px-2 py-0.5 text-xs text-ink-soft">
          {STATUS_LABEL[env.status]}
        </span>
        {env.status === 'sent' ? (
          <span className="text-sm text-ink-soft">
            {env.signingOrder === 'sequential' ? 'One after another' : 'Everyone at once'}
          </span>
        ) : null}
      </div>
      {decliner ? (
        <p className="text-sm text-ink" data-testid="sign-declined">
          {decliner.name} declined {when(decliner.declined_at ?? null)}
          {decliner.decline_reason ? `: “${decliner.decline_reason}”` : ', without a reason'}.
          Nobody else can sign it now.
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-ash">
        {env.signerList.map((s) => {
          const turn = env.upNext.includes(s.id)
          const isMe = mine(s.email)
          return (
            <li
              key={s.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
              data-testid={`sign-progress-${s.id}`}
            >
              <span className="min-w-0 flex-1 text-sm text-ink">
                {s.name} <span className="text-ink-faint">{s.email}</span>
              </span>
              <span className="text-xs text-ink-soft" data-testid="sign-progress-state">
                {personState(s, turn, isMe)}
              </span>
              {env.status === 'sent' && isSender && s.status === 'pending' ? (
                <button
                  type="button"
                  className="rounded-full px-2 py-1 text-xs text-ink-soft ring-1 ring-ash-strong hover:ring-ember"
                  disabled={busy}
                  onClick={() => onFix(s)}
                  data-testid="sign-fix"
                >
                  Change
                </button>
              ) : null}
              {env.status === 'sent' && turn && !isMe && isSender ? (
                <span className="flex gap-1">
                  <button
                    type="button"
                    className="rounded-full px-2 py-1 text-xs text-ink-soft ring-1 ring-ash-strong hover:ring-ember"
                    disabled={busy}
                    onClick={() => onLink(s, false)}
                    data-testid="sign-new-link"
                  >
                    New link
                  </button>
                  {env.canEmail ? (
                    <button
                      type="button"
                      className="rounded-full px-2 py-1 text-xs text-ink-soft ring-1 ring-ash-strong hover:ring-ember"
                      disabled={busy}
                      onClick={() => onLink(s, true)}
                      data-testid="sign-email-again"
                    >
                      Email again
                    </button>
                  ) : null}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function personState(s: SignerView, turn: boolean, isMe: boolean): string {
  if (s.role === 'copy') return 'Gets a copy'
  if (s.status === 'signed') return `Signed ${when(s.signed_at ?? null)}`
  if (s.status === 'declined') return 'Declined'
  if (!turn) return 'Waits for their turn'
  if (isMe) return 'Your turn'
  if (!s.sent_at) return 'Signs in the app'
  if (s.viewed_at) return `Opened ${when(s.viewed_at)}`
  if (!s.linkActive) return 'Link expired: make a new one'
  return s.sent_at ? `Link sent ${when(s.sent_at)}` : 'Waiting'
}

/** A completed envelope: where its sealed PDF and certificate are, and the audit trail. */
export function Finished({ env }: { env: EnvelopeView }) {
  const files = env.result
  return (
    <section
      className="flex flex-col gap-4 rounded-xl bg-paper-raised p-5 ring-1 ring-ash"
      data-testid="sign-finished"
    >
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-paper-sunk px-2 py-0.5 text-xs text-ink-soft">
          {STATUS_LABEL[env.status]}
        </span>
        <span className="text-sm text-ink-soft">{when(env.completed)}</span>
      </div>
      <p className="text-sm text-ink">
        The signed PDF is sealed, so any later change to it shows in a PDF reader. It and its audit
        certificate are in Files, next to {env.sourceName}.
      </p>
      {files ? (
        <div className="flex flex-wrap gap-2">
          <Link
            className={primaryButton}
            to={`/files/${encodeURIComponent(files.space)}/${files.signedFile}`}
            data-testid="sign-open-signed"
          >
            <Icon name="file" />
            Open the signed PDF
          </Link>
          <Link
            className={secondaryButton}
            to={`/files/${encodeURIComponent(files.space)}/${files.certificateFile}`}
            data-testid="sign-open-certificate"
          >
            Open the certificate
          </Link>
        </div>
      ) : null}
      <div>
        <h2 className="mb-2 text-sm font-medium text-ink">Signers</h2>
        <ul className="text-sm text-ink-soft">
          {env.signerList.map((s) => (
            <li key={s.id}>
              {s.name} ({s.email}):{' '}
              {s.status === 'signed' ? `signed ${when(s.signed_at ?? null)}` : s.status}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h2 className="mb-2 text-sm font-medium text-ink">Audit trail</h2>
        <ol className="flex flex-col gap-1 text-sm text-ink-soft" data-testid="sign-audit">
          {env.audit.map((a) => (
            <li key={a.id}>
              {when(a.at)}: {EVENT_LABEL[a.event] ?? a.event}
              {a.email ? ` by ${a.email}` : ''}
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-ink-faint" data-testid="sign-audit-check">
          {env.auditIntact
            ? 'Each event is chained to the one before it, and the chain checks out.'
            : 'The audit trail’s chain doesn’t check out: someone edited this envelope’s file by hand.'}
        </p>
      </div>
    </section>
  )
}

const EVENT_LABEL: Record<string, string> = {
  created: 'Made',
  sent: 'Sent',
  viewed: 'Opened',
  consented: 'Agreed to sign electronically',
  signed: 'Signed',
  declined: 'Declined',
  completed: 'Completed and sealed',
  signer_corrected: 'Changed someone’s name or email',
  copied: 'Copied from an earlier envelope',
}
