// MSW routes for Hotsauce Clips (`/api/clips`, ARCHITECTURE §10.2), in memory and shaped like the
// server's (apps/server/src/clips). Recording isn't in the demo: the sample clips play the site's
// looping app videos, so a visitor can watch one, read its transcript, ask for a summary and trim it
// (the cuts are kept, but the demo can't render a shorter video, so the same one plays).

import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { Clip, ClipCut, ClipSpeaker, TranscriptSegment } from '../api/clips'
import type { FakeUser } from './fakeRepo'
import { ADA, PRIYA, SAM } from './seed'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The site's looping app videos (site/public/video/apps), served from hotsauce.work. */
const VIDEO = 'https://hotsauce.work/video/apps'

const error = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status })

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

interface FakeClip {
  id: string
  title: string
  owner: { name: string; email: string }
  createdAt: string
  updatedAt: string
  /** The whole recording's length, in ms. */
  sourceDurationMs: number
  video: string
  screenLabel: string
  speakers: ClipSpeaker[]
  /** The whole recording's transcript, in seconds. */
  transcript: TranscriptSegment[]
  cuts: ClipCut[]
  aiSummary: string | null
  aiActions: string | null
  /** What "Summarize" and "Action items" give back in the demo. */
  canned: { summary: string; actions: string }
}

export class FakeClips {
  readonly clips = new Map<string, FakeClip>()
}

/** The sample clips: one of the visitor's own and two of the team's. */
export function seedClips(fake: FakeClips, now = Date.now()): void {
  const add = (clip: FakeClip) => fake.clips.set(clip.id, clip)
  add({
    id: 'demo-onboarding-walkthrough',
    title: 'Walkthrough: the new onboarding doc',
    owner: ADA,
    createdAt: iso(now - 2 * HOUR),
    updatedAt: iso(now - 2 * HOUR),
    sourceDurationMs: 27_066,
    video: 'docs',
    screenLabel: 'Onboarding',
    speakers: [{ id: 0, name: 'Ada Lovelace', named: true }],
    transcript: [
      {
        start: 0,
        end: 8,
        speaker: 0,
        text: 'Here’s the onboarding doc I rewrote for new starters, so you don’t have to sit through a call.',
      },
      {
        start: 8,
        end: 15,
        speaker: 0,
        text: 'The first week is now a checklist at the top, and each item links to the doc it needs.',
      },
      {
        start: 15,
        end: 22,
        speaker: 0,
        text: 'I moved the tools section lower and cut the parts nobody read.',
      },
      {
        start: 22,
        end: 27,
        speaker: 0,
        text: 'Leave comments right in the doc by Thursday and I’ll fold them in before Monday.',
      },
    ],
    cuts: [],
    aiSummary:
      'Ada walks through the rewritten onboarding doc: a first-week checklist at the top with links to each doc, the tools section moved lower, and unread parts cut. She asks for comments in the doc by Thursday.',
    aiActions: null,
    canned: {
      summary:
        'Ada walks through the rewritten onboarding doc: a first-week checklist at the top with links to each doc, the tools section moved lower, and unread parts cut. She asks for comments in the doc by Thursday.',
      actions:
        '- [ ] Read the new onboarding doc\n- [ ] Leave comments in the doc by Thursday\n- [ ] Ada folds the comments in before Monday',
    },
  })
  add({
    id: 'demo-task-triage',
    title: 'How I triage the task board on Mondays',
    owner: PRIYA,
    createdAt: iso(now - DAY - 3 * HOUR),
    updatedAt: iso(now - DAY - 3 * HOUR),
    sourceDurationMs: 27_633,
    video: 'tasks',
    screenLabel: 'Tasks',
    speakers: [{ id: 0, name: 'Priya Natarajan', named: true }],
    transcript: [
      {
        start: 0,
        end: 6,
        speaker: 0,
        text: 'Every Monday I start from Today and look at what’s overdue first.',
      },
      {
        start: 6,
        end: 13,
        speaker: 0,
        text: 'Anything nobody owns gets an owner and a date, or it goes to Later.',
      },
      {
        start: 13,
        end: 20,
        speaker: 0,
        text: 'Then the board view, to see what’s stuck in progress for more than a week.',
      },
      {
        start: 20,
        end: 27.6,
        speaker: 0,
        text: 'That’s it, ten minutes. If you take over while I’m away, do the same.',
      },
    ],
    cuts: [],
    aiSummary: null,
    aiActions: null,
    canned: {
      summary:
        'Priya shows her ten-minute Monday task triage: start from Today with what’s overdue, give every unowned task an owner and a date or move it to Later, then check the board for work stuck in progress for over a week.',
      actions:
        '- [ ] Check overdue tasks on Monday\n- [ ] Give unowned tasks an owner and a date\n- [ ] Look for work stuck in progress for over a week',
    },
  })
  add({
    id: 'demo-pilot-timeline',
    title: 'Sketching the pilot timeline',
    owner: SAM,
    createdAt: iso(now - 3 * DAY - 5 * HOUR),
    updatedAt: iso(now - 3 * DAY - 5 * HOUR),
    sourceDurationMs: 11_933,
    video: 'boards',
    screenLabel: 'Pilot plan',
    speakers: [{ id: 0, name: 'Speaker 1', named: false }],
    transcript: [
      {
        start: 0,
        end: 6,
        speaker: 0,
        text: 'Rough sketch of the pilot: kickoff, two weeks of setup, then the first customer check-in.',
      },
      {
        start: 6,
        end: 11.9,
        speaker: 0,
        text: 'Move the boxes around if the dates look wrong to you.',
      },
    ],
    cuts: [],
    aiSummary: null,
    aiActions: null,
    canned: {
      summary:
        'Sam sketches the pilot timeline on a board: kickoff, two weeks of setup, then the first customer check-in, and invites changes to the dates.',
      actions: '- [ ] Check the pilot dates on the board',
    },
  })
}

const cutMs = (cuts: readonly ClipCut[]) => cuts.reduce((ms, c) => ms + (c.endMs - c.startMs), 0)

/** The transcript of the trimmed video: lines inside a cut dropped, the rest moved up. */
function trimmedTranscript(clip: FakeClip): TranscriptSegment[] {
  const out: TranscriptSegment[] = []
  for (const seg of clip.transcript) {
    const startMs = seg.start * 1000
    const endMs = seg.end * 1000
    if (clip.cuts.some((c) => startMs >= c.startMs && endMs <= c.endMs)) continue
    const before = cutMs(clip.cuts.filter((c) => c.endMs <= startMs))
    out.push({ ...seg, start: (startMs - before) / 1000, end: (endMs - before) / 1000 })
  }
  return out
}

function view(clip: FakeClip, user: FakeUser): Clip {
  const isOwner = clip.owner.email === user.email
  const edited = clip.cuts.length > 0
  const url = `${VIDEO}/${clip.video}.mp4`
  return {
    id: clip.id,
    title: clip.title,
    summary: null,
    mode: 'screen_camera',
    status: 'ready',
    error: null,
    durationMs: clip.sourceDurationMs - cutMs(clip.cuts),
    sizeBytes: 3_400_000,
    width: 1280,
    height: 720,
    mimeType: 'video/mp4',
    owner: clip.owner,
    isOwner,
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt,
    transcriptStatus: 'ready',
    transcriptError: null,
    compositeStatus: 'ready',
    screenSurface: 'browser',
    screenLabel: clip.screenLabel,
    speakers: clip.speakers,
    aiSummary: clip.aiSummary,
    aiActions: clip.aiActions,
    editStatus: edited ? 'ready' : 'none',
    edited,
    cuts: isOwner ? clip.cuts : [],
    sourceUrl: isOwner ? url : null,
    sourceDurationMs: isOwner ? clip.sourceDurationMs : null,
    videoUrl: url,
    thumbUrl: `${VIDEO}/${clip.video}.jpg`,
    downloadUrl: url,
  }
}

export interface ClipHandlerDeps {
  clips: FakeClips
  latencyMs: number
  principal: (request: Request) => FakeUser | Response
}

export function clipHandlers(deps: ClipHandlerDeps): AnyHandler[] {
  const { clips: fake, principal } = deps
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())

  type Args = { request: Request; user: FakeUser; params: Record<string, unknown>; url: URL }
  const authed =
    (fn: (args: Args) => Response | Promise<Response>) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      return fn({ request, user, params, url: new URL(request.url) })
    }

  const one = (params: Record<string, unknown>): FakeClip | Response =>
    fake.clips.get(String(params.id)) ?? error(404, 'not_found', 'No such clip')

  /** The clip, if the member made it; a Response otherwise. */
  const own = (user: FakeUser, params: Record<string, unknown>): FakeClip | Response => {
    const clip = one(params)
    if (clip instanceof Response) return clip
    return clip.owner.email === user.email
      ? clip
      : error(403, 'forbidden', 'Only the person who recorded this clip can change it')
  }

  const touch = (clip: FakeClip) => {
    clip.updatedAt = iso(Date.now())
  }

  return [
    // No video storage behind the demo: Record says so instead of recording for nothing.
    http.get(
      '/api/clips/config',
      authed(() => HttpResponse.json({ available: false })),
    ),

    http.get(
      '/api/clips',
      authed(({ user, url }) => {
        const scope = url.searchParams.get('scope') === 'mine' ? 'mine' : 'team'
        const q = url.searchParams.get('q')?.trim().toLowerCase() ?? ''
        const list = [...fake.clips.values()]
          .filter((c) => scope === 'team' || c.owner.email === user.email)
          .filter(
            (c) =>
              !q ||
              c.title.toLowerCase().includes(q) ||
              c.transcript.some((s) => s.text.toLowerCase().includes(q)),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        return HttpResponse.json({ clips: list.map((c) => view(c, user)) })
      }),
    ),

    http.get(
      '/api/clips/:id',
      authed(({ user, params }) => {
        const clip = one(params)
        if (clip instanceof Response) return clip
        return HttpResponse.json({ clip: view(clip, user), transcript: trimmedTranscript(clip) })
      }),
    ),

    http.patch(
      '/api/clips/:id',
      authed(async ({ request, user, params }) => {
        const clip = own(user, params)
        if (clip instanceof Response) return clip
        const body = (await request.json().catch(() => ({}))) as {
          title?: unknown
          speakers?: Record<string, unknown>
        }
        if (typeof body.title === 'string') {
          const title = body.title.replace(/\s+/g, ' ').trim().slice(0, 200)
          if (!title) return error(400, 'bad_request', 'A clip needs a title')
          clip.title = title
        }
        if (body.speakers && typeof body.speakers === 'object') {
          for (const [id, name] of Object.entries(body.speakers)) {
            const speaker = clip.speakers.find((s) => String(s.id) === id)
            if (!speaker || typeof name !== 'string') continue
            const trimmed = name.trim().slice(0, 100)
            speaker.name = trimmed || `Speaker ${speaker.id + 1}`
            speaker.named = trimmed.length > 0
          }
        }
        touch(clip)
        return HttpResponse.json(view(clip, user))
      }),
    ),

    http.delete(
      '/api/clips/:id',
      authed(({ user, params }) => {
        const clip = own(user, params)
        if (clip instanceof Response) return clip
        fake.clips.delete(clip.id)
        return new HttpResponse(null, { status: 204 })
      }),
    ),

    http.post(
      '/api/clips/:id/ai',
      authed(async ({ request, user, params }) => {
        const clip = one(params)
        if (clip instanceof Response) return clip
        const { kind } = (await request.json().catch(() => ({}))) as { kind?: unknown }
        if (kind !== 'summary' && kind !== 'actions') {
          return error(400, 'bad_request', 'Ask for a summary or action items')
        }
        // A moment, as Claude would take (not in tests, which run without latency).
        if (deps.latencyMs > 0) await delay(900)
        if (kind === 'summary') clip.aiSummary = clip.canned.summary
        else clip.aiActions = clip.canned.actions
        return HttpResponse.json(view(clip, user))
      }),
    ),

    http.put(
      '/api/clips/:id/edit',
      authed(async ({ request, user, params }) => {
        const clip = own(user, params)
        if (clip instanceof Response) return clip
        const { cuts } = (await request.json().catch(() => ({}))) as { cuts?: unknown }
        if (!Array.isArray(cuts)) return error(400, 'bad_request', 'Send the parts to cut')
        const clean: ClipCut[] = []
        for (const c of cuts as Partial<ClipCut>[]) {
          const startMs = Math.max(0, Math.round(Number(c?.startMs)))
          const endMs = Math.min(clip.sourceDurationMs, Math.round(Number(c?.endMs)))
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
            return error(400, 'bad_request', 'Each cut needs a start before its end')
          }
          clean.push({ startMs, endMs })
        }
        clean.sort((a, b) => a.startMs - b.startMs)
        if (clip.sourceDurationMs - cutMs(clean) < 1000) {
          return error(400, 'bad_request', 'Leave at least a second of the clip')
        }
        clip.cuts = clean
        touch(clip)
        return HttpResponse.json(view(clip, user))
      }),
    ),

    http.delete(
      '/api/clips/:id/edit',
      authed(({ user, params }) => {
        const clip = own(user, params)
        if (clip instanceof Response) return clip
        clip.cuts = []
        touch(clip)
        return HttpResponse.json(view(clip, user))
      }),
    ),
  ]
}
