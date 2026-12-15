import { z } from 'zod'
import type { Principal } from '../auth/index.js'
import { hash } from '../crypto/index.js'
import { HotsauceError } from '../errors.js'
import { formatCommitMessage } from '../git/index.js'
import type { MeetingResearch } from './research.js'
import type { PeopleDeps, PersonSummary } from './service.js'

const path = '.hearth/people-enrichment.json'
const fact = z.object({
  value: z.string().min(1).max(120),
  url: z.string().url().startsWith('https://'),
})
const record = z.object({
  checked: z.number(),
  facts: z.object({
    role: fact.optional(),
    organization: fact.optional(),
    location: fact.optional(),
  }),
})
const state = z.object({ enabled: z.boolean(), entries: z.record(z.string(), record) })
type State = z.infer<typeof state>
export type Finding = z.infer<typeof record>
const ttl = 90 * 86400000

export function identity(p: PersonSummary) {
  if (p.team || !p.company || !p.name || !p.lastPast) return null
  const name = p.name.trim().replace(/\s+/g, ' ')
  if (!/^[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,5}$/u.test(name) || name.length > 80) return null
  const domain = p.company
  if (
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(domain) ||
    /\.(internal|local|localhost|test|invalid|example)$/i.test(domain)
  )
    return null
  return { key: hash(JSON.stringify([p.email, name, domain])), name, domain }
}

export class Enrichment {
  private active = new Set<string>()
  constructor(
    private deps: Pick<PeopleDeps, 'git' | 'spaces' | 'syncer'>,
    private provider: () => Pick<MeetingResearch, 'hasBudget' | 'profile'> | null,
  ) {}
  private async read(member: Principal) {
    const space = (await this.deps.spaces.visibleSpaces(member)).find(
      (s) => s.kind === 'personal',
    )?.name
    if (!space || member.via) throw new HotsauceError('forbidden', 'Requires a personal space')
    try {
      const file = await this.deps.git.readFile(space, path)
      return { space, blobOid: file.blobOid, data: state.parse(JSON.parse(file.content)) }
    } catch (e) {
      if (e instanceof HotsauceError && e.code === 'not_found')
        return { space, blobOid: null, data: { enabled: false, entries: {} } as State }
      throw e
    }
  }

  async attach(member: Principal, people: PersonSummary[]) {
    if (member.via || !this.provider()) return
    const current = await this.read(member).catch(() => null)
    if (!current?.data.enabled) return
    for (const p of people) {
      const id = identity(p)
      const item = id && current.data.entries[id.key]
      if (!item || item.checked + ttl <= Date.now()) continue
      const facts = { ...item.facts }
      for (const k of ['role', 'organization', 'location'] as const)
        if (p.profile?.[k] || p.inferred?.[k]) delete facts[k]
      if (Object.keys(facts).length) p.research = { checked: item.checked, facts }
    }
  }

  async run(
    member: Principal,
    action: 'status' | 'enable' | 'disable' | 'next',
    list: () => Promise<PersonSummary[]>,
  ) {
    const provider = this.provider()
    const allowed = !!provider?.hasBudget
    const { data, space, blobOid } = await this.read(member)
    const status = () => ({
      allowed,
      enabled: data.enabled,
      checked: Object.values(data.entries).filter((e) => e.checked + ttl > Date.now()).length,
    })
    if (action === 'status') return status()
    const save = async () => {
      const result = await this.deps.git.commit(space, {
        author: { name: member.name, email: member.email },
        message: formatCommitMessage({
          app: 'people',
          verb: 'edit',
          title: 'Private profile research',
        }),
        changes: [{ path, content: JSON.stringify(data) + '\n' }],
        unchanged: { path, blobOid },
      })
      if (result.status === 'conflict')
        throw new HotsauceError('conflict', 'Research settings changed. Reload to retry.')
      await this.deps.syncer.afterHeadChanged(space)
    }
    if (action === 'disable' || action === 'enable') {
      if (action === 'enable' && !allowed)
        throw new HotsauceError('forbidden', 'Admin approval and budget required')
      data.enabled = action === 'enable'
      if (!data.enabled) data.entries = {}
      await save()
      return status()
    }
    if (!data.enabled || !provider || !allowed)
      throw new HotsauceError('forbidden', 'Research is off')
    if (this.active.has(member.userId)) return { ...status(), done: true }
    this.active.add(member.userId)
    try {
      const now = Date.now()
      const candidates = await list()
      const target = candidates.flatMap((p) => {
        const id = identity(p)
        if (!id || (data.entries[id.key]?.checked ?? 0) + ttl > now) return []
        if (
          (['role', 'organization', 'location'] as const).every(
            (k) => p.profile?.[k] || p.inferred?.[k],
          )
        )
          return []
        return [id]
      })[0]
      if (!target) return { ...status(), done: true }
      const latest = await this.read(member)
      if (latest.blobOid !== blobOid || !latest.data.enabled) return { ...status(), done: true }
      if (!this.provider()?.hasBudget) throw new HotsauceError('forbidden', 'Research paused')
      const facts = await provider.profile(member, target.name, target.domain).catch(() => null)
      if (!facts) return { ...status(), paused: true }
      for (const [key, v] of Object.entries(data.entries))
        if (v.checked + ttl <= now) delete data.entries[key]
      data.entries[target.key] = { checked: now, facts }
      await save()
      return { ...status(), found: Object.keys(facts).length > 0 }
    } finally {
      this.active.delete(member.userId)
    }
  }
}
