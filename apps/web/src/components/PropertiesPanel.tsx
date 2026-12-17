import { parseFrontmatter } from '@hotsauce/format'
import { propertyList } from '../lib/format'
import { setProofEnabled, setProofLang, useProofPrefs } from '../lib/proof/prefs'
import { PROOF_LANGS, type ProofLang } from '../lib/proof/proofWasm'
import { SidePanel } from './SidePanel'

/** Frontmatter as fields plus browser-local spelling & grammar settings for Docs. */
export function PropertiesPanel({
  text,
  onEditSource,
  onClose,
}: {
  text: string
  onEditSource: () => void
  onClose: () => void
}) {
  const { data, yamlText } = parseFrontmatter(text)
  const properties = propertyList(data)
  const proof = useProofPrefs()

  return (
    <SidePanel title="Properties" onClose={onClose}>
      <div className="flex flex-col gap-6 p-4">
        <section>
          {properties.length === 0 ? (
            <p className="text-sm text-ink-faint">
              No properties yet. Add a header block at the top of the doc (between --- lines) to set
              some.
            </p>
          ) : (
            <dl className="grid grid-cols-[minmax(5rem,auto)_1fr] gap-x-4 gap-y-2.5 text-sm">
              {properties.map((property) => (
                <div key={property.key} className="contents">
                  <dt className="text-ink-faint">{property.key}</dt>
                  <dd className="min-w-0 break-words text-ink">
                    {Array.isArray(property.value) ? (
                      <span className="flex flex-wrap gap-1">
                        {property.value.map((item) => (
                          <span
                            key={item}
                            className="rounded-full bg-paper-sunk px-2 py-0.5 text-xs"
                          >
                            {item}
                          </span>
                        ))}
                      </span>
                    ) : (
                      property.value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {yamlText === null ? null : (
            <button
              type="button"
              onClick={onEditSource}
              className="mt-5 rounded-lg border border-ash px-3 py-1.5 text-sm text-ink hover:border-ember"
            >
              Edit in the doc
            </button>
          )}
        </section>

        <hr className="border-ash" />

        <section className="flex flex-col gap-3" data-testid="proof-settings">
          <h3 className="text-xs font-medium uppercase tracking-wide text-ink-faint">
            Spelling &amp; grammar
          </h3>
          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm text-ink sm:min-h-0">
            <span>Check spelling &amp; grammar</span>
            <input
              type="checkbox"
              checked={proof.enabled}
              onChange={(e) => setProofEnabled(e.target.checked)}
              data-testid="proof-toggle"
              className="size-4 accent-[var(--ember)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-soft">
            <span>English dialect</span>
            <select
              value={proof.lang}
              disabled={!proof.enabled}
              onChange={(e) => setProofLang(e.target.value as ProofLang)}
              data-testid="proof-lang"
              className="h-10 rounded-lg border border-ash bg-paper px-2.5 text-base text-ink focus:border-ember focus:outline-none disabled:opacity-50 sm:h-9 sm:text-sm"
            >
              {PROOF_LANGS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs text-ink-faint">
            Runs offline right in your browser and automatically uses your personal and team word
            lists. Click or tap an underlined word to fix it or add it to your word list.
          </p>
        </section>
      </div>
    </SidePanel>
  )
}
