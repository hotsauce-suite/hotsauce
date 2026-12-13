import type { DraftPerson, SigningOrder } from '../../api/sign'
import { Icon } from '../../components/Icon'
import { inputClass } from '../../routes/org/fields'
import { secondaryButton } from '../meetings/components/common'
import { moveUp, nextPersonId } from './people'

/** A select sized to its options (the input class stretches to the full width). */
const selectClass = `${inputClass.replace('w-full', '')} h-9 w-auto`

/** Who is on a draft: who signs, who gets a copy, and whether they sign in order. */
export function People({
  people,
  order,
  myEmail,
  mine,
  myName,
  onChange,
  onOrder,
}: {
  people: DraftPerson[]
  order: SigningOrder
  myEmail: string | undefined
  mine: (email: string | undefined) => boolean
  myName: string
  onChange: (people: DraftPerson[]) => void
  onOrder: (order: SigningOrder) => void
}) {
  const set = (i: number, patch: Partial<DraftPerson>) =>
    onChange(people.map((p, j) => (j === i ? { ...p, ...patch } : p)))
  const add = (name = '', email = '') =>
    onChange([
      ...people,
      { id: nextPersonId(people), name, email, order: people.length + 1, role: 'signer' },
    ])
  const signers = people.filter((p) => p.role !== 'copy').length
  const hasMe = people.some((p) => mine(p.email))
  return (
    <section
      className="flex flex-col gap-3 rounded-xl bg-paper-raised p-4 ring-1 ring-ash"
      aria-label="People"
      data-testid="sign-people"
    >
      <div>
        <h2 className="text-sm font-medium text-ink">Who signs</h2>
        <p className="text-sm text-ink-soft">
          Each person who signs gets their own link and doesn’t need an account; you sign here.
          Someone who only gets a copy is emailed the signed PDF at the end.
        </p>
      </div>
      <ol className="flex flex-col gap-2">
        {people.map((p, i) => (
          <li
            key={p.id}
            className="flex flex-wrap items-center gap-2"
            data-testid={`sign-person-${i + 1}`}
          >
            {order === 'sequential' ? (
              <span className="w-5 text-right text-sm text-ink-faint">{i + 1}.</span>
            ) : null}
            <input
              className={`${inputClass} h-9 min-w-0 flex-1 basis-40`}
              placeholder="Name"
              aria-label="Name"
              value={p.name}
              maxLength={120}
              onChange={(e) => set(i, { name: e.target.value })}
              data-testid="sign-person-name"
            />
            <input
              className={`${inputClass} h-9 min-w-0 flex-[1.4] basis-56`}
              placeholder="Email"
              aria-label="Email"
              type="email"
              value={p.email}
              maxLength={320}
              onChange={(e) => set(i, { email: e.target.value })}
              data-testid="sign-person-email"
            />
            <select
              className={selectClass}
              aria-label="Signs or gets a copy"
              value={p.role}
              onChange={(e) => set(i, { role: e.target.value === 'copy' ? 'copy' : 'signer' })}
              data-testid="sign-person-role"
            >
              <option value="signer">Signs</option>
              <option value="copy">Gets a copy</option>
            </select>
            {order === 'sequential' && i > 0 ? (
              <button
                type="button"
                className="rounded-full px-2 py-1 text-xs text-ink-soft ring-1 ring-ash-strong hover:ring-ember"
                aria-label={`Move ${p.name || 'this person'} up`}
                onClick={() => onChange(moveUp(people, i))}
              >
                Move up
              </button>
            ) : null}
            <button
              type="button"
              className="rounded-full p-1.5 text-ink-soft hover:bg-paper-sunk"
              aria-label={`Remove ${p.name || 'this person'}`}
              onClick={() => onChange(people.filter((_, j) => j !== i))}
              data-testid="sign-person-remove"
            >
              <Icon name="close" className="size-4" />
            </button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={secondaryButton}
          disabled={people.length >= 10}
          onClick={() => add()}
          data-testid="sign-person-add"
        >
          <Icon name="plus" />
          Add a person
        </button>
        {!hasMe && myEmail ? (
          <button
            type="button"
            className={secondaryButton}
            disabled={people.length >= 10}
            onClick={() => add(myName, myEmail)}
          >
            Add me
          </button>
        ) : null}
        {signers > 1 ? (
          <label className="ml-auto flex items-center gap-2 text-sm text-ink-soft">
            <input
              type="checkbox"
              checked={order === 'sequential'}
              onChange={(e) => onOrder(e.target.checked ? 'sequential' : 'parallel')}
              data-testid="sign-order"
            />
            Sign one after another, in this order
          </label>
        ) : null}
      </div>
    </section>
  )
}
