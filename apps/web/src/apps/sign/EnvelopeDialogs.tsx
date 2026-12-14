import { useState } from 'react'
import type { EnvelopeView, SigningLink } from '../../api/sign'
import { product } from '../../brand/product'
import { Dialog } from '../../components/Dialog'
import { inputClass } from '../../routes/org/fields'
import { primaryButton, secondaryButton } from '../meetings/components/common'

/** Before sending: who gets a link now, and how. */
export function SendSummary({
  env,
  mine,
}: {
  env: EnvelopeView
  mine: (email: string | undefined) => boolean
}) {
  const signers = env.signerList.filter((s) => s.role !== 'copy')
  const others = signers.filter((s) => !mine(s.email))
  const first =
    env.signingOrder === 'sequential' ? others.filter((s) => s.order === signers[0]?.order) : others
  const copies = env.signerList.filter((s) => s.role === 'copy')
  return (
    <div className="flex flex-col gap-2 text-sm text-ink-soft">
      {first.length > 0 ? (
        <p>
          {env.canEmail ? 'We’ll email' : 'You’ll get'} a signing link for{' '}
          {first.map((s) => s.name).join(', ')}
          {env.canEmail ? '.' : ' to send yourself: email isn’t set up on this server.'}
        </p>
      ) : null}
      {env.signingOrder === 'sequential' && signers.length > 1 ? (
        <p>They sign one after another; each person gets their link when the one before signs.</p>
      ) : null}
      {signers.some((s) => mine(s.email)) ? (
        <p>You sign here in {product()}, when it’s your turn.</p>
      ) : null}
      {copies.length > 0 ? (
        <p>{copies.map((s) => s.name).join(', ')} will get the signed PDF at the end.</p>
      ) : null}
      <p>Once it’s sent, the document and its fields can’t change.</p>
    </div>
  )
}

/** The signing links just made, to copy and send by hand when they weren't emailed. */
export function LinksDialog({ links, onClose }: { links: SigningLink[]; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null)
  const emailed = links.every((l) => l.emailed)
  return (
    <Dialog title={emailed ? 'Sent' : 'Send these links'} onClose={onClose}>
      <p className="text-sm text-ink-soft">
        {emailed
          ? 'Each person was emailed their own link. You can copy a link too; it’s only for them.'
          : 'Send each person their own link, by email or a message. A link is only for that person, works for 30 days, and you won’t see it again here.'}
      </p>
      <ul className="mt-3 flex flex-col gap-3" data-testid="sign-links">
        {links.map((l) => (
          <li key={l.signer} className="flex flex-col gap-1">
            <span className="text-sm text-ink">
              {l.name} ({l.email}){l.emailed ? ' · emailed' : ''}
            </span>
            <div className="flex gap-2">
              <input
                className={`${inputClass} h-9 font-mono text-xs`}
                readOnly
                value={l.url}
                aria-label={`Signing link for ${l.name}`}
                onFocus={(e) => e.target.select()}
                data-testid="sign-link-url"
              />
              <button
                type="button"
                className={`${secondaryButton} h-9 shrink-0`}
                onClick={() => {
                  void navigator.clipboard?.writeText(l.url).then(
                    () => setCopied(l.signer),
                    () => {},
                  )
                }}
                data-testid="sign-link-copy"
              >
                {copied === l.signer ? 'Copied' : 'Copy'}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex justify-end">
        <button type="button" className={primaryButton} onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  )
}
