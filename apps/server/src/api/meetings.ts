import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { suggestFolders, suggestNote } from '@hotsauce/format'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { DEFAULT_ASSISTANT_MODEL } from '../assistant/index.js'
import { commentRemovals } from '../comments/index.js'
import { HotsauceError } from '../errors.js'
import { LocalAudioStore } from '../meetings/audio/index.js'
import {
  attachMeeting,
  completeActionItem,
  createFolder,
  deleteMeeting,
  dismissSuggestion,
  enhanceNote,
  GranolaMeeting,
  importGranola,
  isSupportedMediaFilename,
  KeptAudioSchema,
  keptAudioKey,
  keptAudioPath,
  listActionItems,
  listFolders,
  listMeetings,
  MAX_IMPORT_MEETINGS,
  MAX_UPLOAD_BYTES,
  moveMeeting,
  nameSpeakers,
  previousInSeries,
  readDismissed,
  removeFolder,
  renameFolder,
  uploadMeetingRecording,
} from '../meetings/index.js'
import {
  buildMeetingContext,
  detectLiveAssistOpportunity,
  type LiveAssistStreamEvent,
  streamLiveAssist,
} from '../meetings/live-assist/index.js'
import { PushSubscriptionSchema, platformOf } from '../meetings/reminders/index.js'
import { indexReader } from '../tasks/helpers.js'
import { parseRange } from './clips.js'
import { type AppDeps, type AppEnv, authorOf } from './env.js'
import { linksInto, transcriptFollows } from './files.js'
import { afterCommit, writablePath } from './save.js'
import { sessionOnly, viaFor } from './tokens.js'
import { PathParam, valid } from './validate.js'

const SessionId = z.object({ id: z.string().min(1) })

/** ARCHITECTURE §7.2. Session routes are the owner's alone (403 for anyone else). */
export function meetingRoutes(deps: AppDeps) {
  const { git, spaces, meetings } = deps
  const { sessions } = meetings

  const assertAccess = (principal: AppEnv['Variables']['principal'], space: string) => {
    if (!spaces.canAccess(principal, space)) {
      throw new HotsauceError('forbidden', `You don't have access to the space "${space}"`)
    }
  }

  /** Folders' moves (docs/PLAN-meeting-folders.md): the files API's move, links and transcript. */
  const folderDeps = (principal: AppEnv['Variables']['principal']) => ({
    git,
    index: deps.index,
    move: async (space: string, from: string, to: string) => {
      await git.move(space, from, to, authorOf(principal), async (headOid) => [
        ...(await linksInto(git, space, from, to, headOid)),
        ...(await transcriptFollows(git, space, from, to, headOid)),
      ])
    },
    afterChange: (space: string) => deps.syncer.afterHeadChanged(space),
    busy: (id: string) => meetings.sessions.cleanupRunning(id),
  })
  const FolderName = z.string().min(1).max(200)

  return (
    new Hono<AppEnv>()
      .basePath('/meetings')
      .get('/settings', (c) =>
        c.json({
          keepAudio: {
            available: sessions.canKeepAudio,
            byDefault: sessions.keepsAudioByDefault,
            // Kept audio is deleted this many days after recording; 0 keeps it forever.
            retentionDays: deps.config.MEETING_AUDIO_RETENTION_DAYS,
          },
          upload: { available: meetings.uploads.available },
          liveAssist: { available: deps.config.LLM_PROVIDER !== 'none' },
        }),
      )
      .post(
        '/uploads',
        valid(
          'json',
          z.object({
            filename: z.string().min(1).max(300),
            size: z.number().int().positive(),
            template: z.string().min(1).optional(),
            space: z.string().min(1).optional(),
            title: z.string().max(200).optional(),
            keepAudio: z.boolean().optional(),
            tz: z.string().min(1).optional(),
          }),
        ),
        async (c) => {
          const body = c.req.valid('json')
          return c.json(await meetings.uploads.start(c.get('principal'), body), 201)
        },
      )
      .put(
        '/uploads/:id/chunk',
        valid('param', SessionId),
        valid('query', z.object({ index: z.coerce.number().int().min(0) })),
        async (c) => {
          const { id } = c.req.valid('param')
          const { index } = c.req.valid('query')
          await meetings.uploads.putChunk(
            c.get('principal'),
            id,
            index,
            new Uint8Array(await c.req.arrayBuffer()),
          )
          return c.body(null, 204)
        },
      )
      .post('/uploads/:id/complete', valid('param', SessionId), async (c) => {
        const principal = c.get('principal')
        const saved = await meetings.uploads.complete(principal, c.req.valid('param').id)
        return c.json(saved)
      })
      .delete('/uploads/:id', valid('param', SessionId), async (c) => {
        await meetings.uploads.abort(c.get('principal'), c.req.valid('param').id)
        return c.body(null, 204)
      })
      .post(
        '/transcribe-file',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            id: z.string().regex(/^[0-9A-Z]{26}$/),
            tz: z.string().min(1).optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const saved = await meetings.uploads.transcribeFile(
            principal,
            body,
            (p, space, id, opts) => deps.files.openMedia(p, space, id, opts),
          )
          return c.json(saved)
        },
      )
      /**
       * Whether a recording's kept audio was removed by the retention job (from its own record),
       * or when it will be while the first-run grace period holds it back.
       */
      .get(
        '/audio/status',
        valid(
          'query',
          z.object({ space: z.string().min(1), id: z.string().regex(/^[0-9A-Z]{26}$/) }),
        ),
        async (c) => {
          const { space, id } = c.req.valid('query')
          assertAccess(c.get('principal'), space)
          return c.json(await deps.keptAudioRetention.status(space, id))
        },
      )
      /** A meeting's kept audio, one track as WAV, for anyone who can see the space it's in. */
      .get(
        '/audio',
        valid(
          'query',
          z.object({
            space: z.string().min(1),
            id: z.string().regex(/^[0-9A-Z]{26}$/),
            track: z.enum(['me', 'them']),
            inline: z.enum(['0', '1']).optional(),
          }),
        ),
        async (c) => {
          const { space, id, track, inline } = c.req.valid('query')
          assertAccess(c.get('principal'), space)
          const store = meetings.audioStore
          if (!store) throw new HotsauceError('not_found', 'Kept audio isn’t set up on this server')
          const { content } = await git.readFile(space, keptAudioPath(id))
          const pointer = KeptAudioSchema.safeParse(parseYaml(content))
          const kept = pointer.success ? pointer.data : null
          const key = keptAudioKey(space, id, track)
          // A pointer for another meeting, or naming another key, was not written by Hotsauce.
          if (kept?.id !== id || kept.tracks[track]?.key !== key) {
            throw new HotsauceError('not_found', `No ${track} audio kept for ${id}`)
          }
          if (kept.store !== store.kind) {
            throw new HotsauceError('not_found', `This audio is in ${kept.store} storage`)
          }
          const disposition =
            inline === '1' ? 'inline' : `attachment; filename="${id}-${track}.wav"`
          if (store instanceof LocalAudioStore) {
            const file = store.pathOf(key)
            let size: number
            try {
              size = (await stat(file)).size
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
                throw new HotsauceError('not_found', `${key} is missing from the audio store`)
              }
              throw err
            }
            const headers: Record<string, string> = {
              'Content-Type': 'audio/wav',
              'Accept-Ranges': 'bytes',
              'Content-Disposition': disposition,
              'Cache-Control': 'private, max-age=3600',
            }
            const rangeHeader = c.req.header('range')
            if (size === 0) {
              if (rangeHeader) {
                return c.body(null, 416, { ...headers, 'Content-Range': 'bytes */0' })
              }
              return c.body(new Uint8Array(0), 200, { ...headers, 'Content-Length': '0' })
            }
            const range = parseRange(rangeHeader, size)
            if (range === 'unsatisfiable') {
              return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${size}` })
            }
            const { start, end } = range ?? { start: 0, end: size - 1 }
            const body = Readable.toWeb(createReadStream(file, { start, end }))
            headers['Content-Length'] = String(end - start + 1)
            if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
            return c.body(body as ReadableStream<Uint8Array>, range ? 206 : 200, headers)
          }
          const object = await store.get(key)
          if (!object)
            throw new HotsauceError('not_found', `${key} is missing from the audio store`)
          return c.body(object.body, 200, {
            'Content-Type': 'audio/wav',
            'Accept-Ranges': 'none',
            'Content-Length': String(object.size),
            'Content-Disposition': disposition,
            'Cache-Control': 'private, max-age=3600',
          })
        },
      )
      /** Meeting reminders by web push (PRD §6.1): the key to subscribe with, and (un)subscribing. */
      .get('/reminders', (c) => c.json({ publicKey: meetings.vapidPublicKey }))
      .post(
        '/reminders',
        valid('json', z.object({ subscription: PushSubscriptionSchema })),
        async (c) => {
          sessionOnly(c.get('principal'))
          if (!meetings.reminders) {
            throw new HotsauceError('bad_request', 'Meeting reminders aren’t set up on this server')
          }
          await meetings.reminderStore.subscribe(
            c.get('principal'),
            c.req.valid('json').subscription,
            platformOf(c.req.header('User-Agent')),
          )
          return c.body(null, 204)
        },
      )
      /** Settings' "Send test notification": one push to each of the caller's browsers. */
      .post('/reminders/test', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const sender = meetings.pushSender
        if (!sender) {
          throw new HotsauceError('bad_request', 'Notifications aren’t set up on this server')
        }
        const mine = (await meetings.reminderStore.subscribers()).filter(
          (s) => s.principal.email === principal.email,
        )
        let sent = 0
        let failed = 0
        for (const { subscription } of mine) {
          const result = await sender
            .send(
              subscription,
              {
                title: 'Test notification',
                body: 'Notifications are working.',
                url: '/settings',
                tag: 'hotsauce-test',
              },
              { browserOnly: true },
            )
            .catch(() => 'failed' as const)
          if (result === 'sent') sent++
          if (result === 'failed') failed++
          if (result === 'gone') {
            await meetings.reminderStore.unsubscribe(subscription.endpoint, principal.email)
          }
        }
        return c.json({ sent, failed })
      })
      .delete('/reminders', valid('json', z.object({ endpoint: z.string().url() })), async (c) => {
        sessionOnly(c.get('principal'))
        await meetings.reminderStore.unsubscribe(
          c.req.valid('json').endpoint,
          c.get('principal').email,
        )
        return c.body(null, 204)
      })
      .get('/templates', async (c) => {
        const templates = await meetings.templates.listTemplates(c.get('principal'))
        return c.json(
          templates.map(({ id, name, description, source }) => ({ id, name, description, source })),
        )
      })
      .get(
        '/',
        valid(
          'query',
          z.object({
            space: z.string().optional(),
            from: z.string().optional(),
            to: z.string().optional(),
            person: z.string().optional(),
            company: z.string().optional(),
            folder: z.string().optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const { space, ...filters } = c.req.valid('query')
          if (space) assertAccess(principal, space)
          const names = space ? [space] : (await spaces.visibleSpaces(principal)).map((s) => s.name)
          return c.json(listMeetings(deps.index, names, filters))
        },
      )
      /** Folders in Meetings (docs/PLAN-meeting-folders.md R1–R7). */
      .get('/folders', async (c) => {
        const names = (await spaces.visibleSpaces(c.get('principal'))).map((s) => s.name)
        return c.json(await listFolders({ git, index: deps.index }, names))
      })
      .post(
        '/folders',
        valid('json', z.object({ space: z.string().min(1), name: FolderName })),
        async (c) => {
          const principal = c.get('principal')
          const { space, name } = c.req.valid('json')
          assertAccess(principal, space)
          return c.json(await createFolder(folderDeps(principal), space, name, authorOf(principal)))
        },
      )
      .post(
        '/folders/rename',
        valid('json', z.object({ space: z.string().min(1), name: FolderName, to: FolderName })),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          return c.json(await renameFolder(folderDeps(principal), body))
        },
      )
      .post(
        '/folders/remove',
        valid('json', z.object({ space: z.string().min(1), name: FolderName })),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          return c.json(await removeFolder(folderDeps(principal), body, authorOf(principal)))
        },
      )
      .post(
        '/move',
        valid(
          'json',
          z.object({ space: z.string().min(1), path: PathParam, folder: FolderName.nullable() }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const path = writablePath(body.path)
          return c.json(await moveMeeting(folderDeps(principal), { ...body, path }))
        },
      )
      .get('/suggestions', async (c) => {
        const principal = c.get('principal')
        const names = (await spaces.visibleSpaces(principal)).map((s) => s.name)
        const notes = names.flatMap((space) =>
          deps.index
            .listFiles({ space, kind: 'meeting', prefix: 'meetings/' })
            .map((f) => suggestNote(space, f.path, f.frontmatter))
            .filter((n) => n !== null),
        )
        const dismissed = await readDismissed(git, names, deps.fileCache)
        const readable = notes.filter((n) => !dismissed.unreadable.has(n.space))
        return c.json(suggestFolders(readable, principal.email, dismissed.keys))
      })
      .post(
        '/suggestions/dismiss',
        valid('json', z.object({ space: z.string().min(1), path: PathParam, folder: FolderName })),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          await dismissSuggestion(
            { ...folderDeps(principal), cache: deps.fileCache },
            body,
            authorOf(principal),
          )
          return c.body(null, 204)
        },
      )
      .post(
        '/sessions',
        valid(
          'json',
          z.object({
            title: z.string().max(200).optional(),
            template: z.string().min(1).optional(),
            calendarEventId: z.string().min(1).optional(),
            /** The Google Meet call it records, so a resumed capture can find its tab. */
            meetCode: z
              .string()
              .regex(/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/)
              .optional(),
            /** The owner's IANA time zone; the note is dated in it. */
            tz: z.string().min(1).optional(),
            /** Continue recording onto an existing finished meeting note. */
            resume: z
              .object({
                space: z.string().min(1),
                path: PathParam,
              })
              .optional(),
            /** Optional override for whether the meeting saves to team or personal space. */
            space: z.enum(['team', 'personal']).optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          let resume: { space: string; path: string } | undefined
          if (body.resume) {
            assertAccess(principal, body.resume.space)
            resume = { space: body.resume.space, path: writablePath(body.resume.path) }
          }
          const session = await sessions.create(principal, {
            ...withoutUndefined(body),
            ...(resume ? { resume } : {}),
          })
          // Taking notes enrols the member for the nightly agent brief (ARCHITECTURE §13.2).
          if (deps.config.APP_EDITION !== 'voice') {
            await deps.briefs
              .touch(principal, body.tz)
              .catch((err: unknown) => console.error(`brief: couldn't enrol a member: ${err}`))
          }
          return c.json(session)
        },
      )
      .get('/sessions', (c) => c.json(sessions.list(c.get('principal'))))
      .get('/sessions/:id', valid('param', SessionId), (c) =>
        c.json(sessions.get(c.req.valid('param').id, c.get('principal'))),
      )
      .put(
        '/sessions/:id/notes',
        valid('param', SessionId),
        valid('json', z.object({ text: z.string() })),
        async (c) => {
          const { id } = c.req.valid('param')
          sessions.get(id, c.get('principal'))
          await sessions.setRawNotes(id, c.req.valid('json').text)
          return c.body(null, 204)
        },
      )
      .put(
        '/sessions/:id/space',
        valid('param', SessionId),
        valid('json', z.object({ space: z.enum(['team', 'personal']) })),
        async (c) => {
          const { id } = c.req.valid('param')
          const { space } = c.req.valid('json')
          return c.json(await sessions.setSpace(id, c.get('principal'), space))
        },
      )
      .put(
        '/sessions/:id/keep-audio',
        valid('param', SessionId),
        valid('json', z.object({ keep: z.boolean() })),
        async (c) => {
          const { id } = c.req.valid('param')
          sessions.get(id, c.get('principal'))
          return c.json(await sessions.setKeepAudio(id, c.req.valid('json').keep))
        },
      )
      .put(
        '/sessions/:id/title',
        valid('param', SessionId),
        valid('json', z.object({ title: z.string() })),
        async (c) => {
          const { id } = c.req.valid('param')
          sessions.get(id, c.get('principal'))
          return c.json(await sessions.setTitle(id, c.req.valid('json').title))
        },
      )
      .post('/sessions/:id/pause', valid('param', SessionId), async (c) => {
        const { id } = c.req.valid('param')
        sessions.get(id, c.get('principal'))
        return c.json(await sessions.pause(id))
      })
      .post('/sessions/:id/resume', valid('param', SessionId), async (c) => {
        const { id } = c.req.valid('param')
        sessions.get(id, c.get('principal'))
        return c.json(await sessions.resume(id))
      })
      .post(
        '/sessions/:id/stop',
        valid('param', SessionId),
        valid(
          'json',
          z.object({
            keepAudio: z.boolean().optional(),
            space: z.enum(['personal', 'team']).optional(),
            allowMissingTranscript: z.boolean().optional(),
            /** The raw notes as last typed; they replace what the session holds. */
            notes: z.string().optional(),
            /** The title as last shown; it replaces the session's, as Rename would. */
            title: z.string().optional(),
          }),
        ),
        async (c) => {
          const { id } = c.req.valid('param')
          sessions.get(id, c.get('principal'))
          const saved = await sessions.stop(
            id,
            withoutUndefined(c.req.valid('json')),
            c.get('principal'),
          )
          return c.json(saved)
        },
      )
      .post(
        '/sessions/:id/assist/detect',
        valid('param', SessionId),
        valid(
          'json',
          z.object({
            recentTranscript: z
              .array(
                z.object({
                  track: z.enum(['me', 'them']),
                  speaker: z.string().max(120),
                  text: z.string().max(4000),
                }),
              )
              .max(60),
            coveredTopics: z.array(z.string().max(140)).max(50).default([]),
            singleMic: z.boolean().default(false),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const { id } = c.req.valid('param')
          const meta = sessions.meta(id, principal)
          if (deps.config.LLM_PROVIDER === 'none') {
            throw new HotsauceError(
              'not_configured',
              'Live assist needs an Anthropic API key. An admin can add one in Settings.',
            )
          }
          deps.assistant.checkAllowance(principal)
          const sessionContext = await buildMeetingContext(
            { calendar: meetings.calendar, people: deps.people },
            principal,
            meta,
          )
          const body = c.req.valid('json')
          const result = await detectLiveAssistOpportunity(
            {
              provider: deps.config.LLM_PROVIDER,
              apiKey: deps.config.ANTHROPIC_API_KEY,
              model: deps.config.CLEANUP_MODEL,
              store: deps.assistant.store,
            },
            principal,
            sessionContext,
            body,
            c.req.raw.signal,
          )
          return c.json(result)
        },
      )
      .post(
        '/sessions/:id/assist/stream',
        valid('param', SessionId),
        valid(
          'json',
          z.object({
            mode: z.enum(['auto', 'answer_last', 'custom', 'dig_deeper']),
            kind: z.enum(['answer', 'context']).optional(),
            topic: z.string().max(160).optional(),
            prompt: z.string().max(2000).optional(),
            quote: z.string().max(400).optional(),
            previousAnswer: z.string().max(6000).optional(),
            singleMic: z.boolean().optional(),
            recentTranscript: z
              .array(
                z.object({
                  track: z.enum(['me', 'them']),
                  speaker: z.string().max(120),
                  text: z.string().max(4000),
                }),
              )
              .max(80)
              .default([]),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const { id } = c.req.valid('param')
          const meta = sessions.meta(id, principal)
          if (deps.config.LLM_PROVIDER === 'none') {
            throw new HotsauceError(
              'not_configured',
              'Live assist needs an Anthropic API key. An admin can add one in Settings.',
            )
          }
          deps.assistant.checkAllowance(principal)
          const body = c.req.valid('json')
          const sessionContext = await buildMeetingContext(
            { calendar: meetings.calendar, people: deps.people },
            principal,
            meta,
          )
          const model =
            deps.config.ASSISTANT_MODEL ??
            (deps.org.settings().assistantModel || DEFAULT_ASSISTANT_MODEL)
          return streamSSE(c, async (stream) => {
            const abort = new AbortController()
            stream.onAbort(() => abort.abort())
            let pending: Promise<void> = Promise.resolve()
            const send = (event: LiveAssistStreamEvent) => {
              pending = pending.then(() =>
                stream.writeSSE({ event: event.type, data: JSON.stringify(event) }),
              )
            }
            const keepalive = setInterval(() => {
              pending = pending.then(() => stream.write(': ping\n\n')).then(() => {})
            }, 15_000)
            try {
              await streamLiveAssist(
                {
                  provider: deps.config.LLM_PROVIDER,
                  apiKey: deps.config.ANTHROPIC_API_KEY,
                  model,
                  toolboxDeps: deps,
                  store: deps.assistant.store,
                },
                principal,
                sessionContext,
                body,
                send,
                abort.signal,
              )
            } catch (err) {
              if (abort.signal.aborted) return
              if (!(err instanceof HotsauceError)) console.error('live-assist: stream failed:', err)
              const message =
                err instanceof HotsauceError ? err.message : 'Something went wrong; try again.'
              const details = err instanceof HotsauceError ? err.details : undefined
              send({ type: 'error', message, ...(details !== undefined ? { details } : {}) })
            } finally {
              clearInterval(keepalive)
            }
            await pending
          })
        },
      )
      .get('/action-items', async (c) => {
        const principal = c.get('principal')
        const visible = await spaces.visibleSpaces(principal)
        // The index's copy of each note's body, not two Git reads per note (ARCHITECTURE §16).
        const read = indexReader(deps.index)
        return c.json(await listActionItems({ index: deps.index, git: read }, principal, visible))
      })
      .post(
        '/action-items/done',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            path: PathParam,
            line: z.number().int().min(1),
            text: z.string().trim().min(1).max(2000),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const path = writablePath(body.path)
          await completeActionItem(
            { git, afterCommit: (space, p, commit) => afterCommit(deps, space, p, commit) },
            principal,
            { ...body, path },
          )
          return c.json({ ok: true })
        },
      )
      .post(
        '/enhance',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            path: PathParam,
            template: z.string().min(1).optional(),
            /** Replace edits made since the last enhance. */
            force: z.boolean().optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const path = writablePath(body.path)
          const result = await enhanceNote(
            {
              git,
              templates: meetings.templates,
              enhancer: meetings.enhancer,
              calendar: meetings.calendar,
              previousInSeries: (principal, note) =>
                previousInSeries({ index: deps.index, git, spaces }, principal, note),
              afterCommit: (space, path, commit) => afterCommit(deps, space, path, commit),
              transcriptSettled: (id) => meetings.sessions.cleanupSettled(id),
            },
            principal,
            { ...body, path },
          )
          return c.json(result)
        },
      )
      /** Attaches a voice note (or unattached meeting note) to a calendar event. */
      .post(
        '/attach',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            path: PathParam,
            eventId: z.string().min(1),
            /** Event start ISO timestamp so events on other days can be found. */
            at: z.string().min(1).optional(),
            template: z.string().min(1).optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const path = writablePath(body.path)
          const result = await attachMeeting(
            {
              git,
              calendar: meetings.calendar,
              templates: meetings.templates,
              internalDomains: deps.config.ALLOWED_EMAIL_DOMAINS,
              afterCommit: (space, path, commit) => afterCommit(deps, space, path, commit),
              transcriptBusy: (id) => meetings.sessions.cleanupRunning(id),
            },
            principal,
            { ...body, path },
          )
          return c.json(result)
        },
      )
      /** Past meetings from Granola's CSV export, into the member's personal space (§7.12). */
      /** Uploads an existing audio/video recording, transcribes with speaker labels, and generates notes. */
      .post('/upload', async (c) => {
        const principal = sessionOnly(c.get('principal'))
        const contentLength = Number(c.req.header('content-length') ?? '0')
        if (contentLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
          throw new HotsauceError(
            'bad_request',
            'That file is larger than 200 MB. Split or compress it and try again.',
            { status: 413 },
          )
        }
        const form = await c.req.formData()
        const file = form.get('file')
        if (!(file instanceof File)) {
          throw new HotsauceError('bad_request', 'Choose an audio or video file to upload.')
        }
        if (!isSupportedMediaFilename(file.name, file.type)) {
          throw new HotsauceError(
            'bad_request',
            'Unsupported file type. Upload MP3, M4A, WAV, MP4, MOV, WEBM, or OGG.',
            { status: 415 },
          )
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          throw new HotsauceError(
            'bad_request',
            'That file is larger than 200 MB. Split or compress it and try again.',
            { status: 413 },
          )
        }
        const rawSpace = form.get('space')
        const space = rawSpace === 'team' ? 'team' : 'personal'
        const rawTitle = form.get('title')
        const rawTemplate = form.get('template')
        const rawTz = form.get('tz')
        const bytes = new Uint8Array(await file.arrayBuffer())
        const result = await uploadMeetingRecording(
          {
            git,
            spaces,
            templates: meetings.templates,
            retranscriber: meetings.uploadRetranscriber ?? null,
            audioStore: meetings.audioStore,
            ffmpegPath: deps.config.FFMPEG_PATH,
            vocabulary: (p) => deps.dictation.keyterms(p),
            afterCommit: (s, notePath, commit) => afterCommit(deps, s, notePath, commit),
            enhance: async ({ principal: p, space: s, path: notePath, template }) => {
              await enhanceNote(
                {
                  git,
                  templates: meetings.templates,
                  enhancer: meetings.enhancer,
                  calendar: meetings.calendar,
                  previousInSeries: (who, note) =>
                    previousInSeries({ index: deps.index, git, spaces }, who, note),
                  afterCommit: (sp, np, cm) => afterCommit(deps, sp, np, cm),
                },
                p,
                { space: s, path: notePath, template },
              )
              return true
            },
          },
          principal,
          authorOf(principal),
          {
            filename: file.name,
            bytes,
            title: typeof rawTitle === 'string' ? rawTitle : undefined,
            space,
            template: typeof rawTemplate === 'string' && rawTemplate ? rawTemplate : undefined,
            tz: typeof rawTz === 'string' && rawTz ? rawTz : undefined,
          },
        )
        return c.json(result, 201)
      })
      .post(
        '/import/granola',
        valid(
          'json',
          z.object({
            meetings: z.array(GranolaMeeting).min(1).max(MAX_IMPORT_MEETINGS),
            tz: z.string().min(1).max(100),
          }),
        ),
        async (c) => {
          const principal = sessionOnly(c.get('principal'))
          const result = await importGranola(
            {
              git,
              index: deps.index,
              spaces,
              afterCommit: (space) => deps.syncer.afterHeadChanged(space),
            },
            principal,
            c.req.valid('json').meetings,
            c.req.valid('json').tz,
          )
          return c.json(result)
        },
      )
      /** Names speakers ("Speaker 1" → "Priya Shah") in a meeting's transcript and note. */
      .post(
        '/speakers',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            path: PathParam,
            names: z
              .record(z.string().min(1).max(80), z.string().max(200))
              .refine((n) => Object.keys(n).length > 0 && Object.keys(n).length <= 20, {
                message: 'Name between 1 and 20 speakers',
              }),
            transcriptBlobOid: z
              .string()
              .regex(/^[0-9a-f]{40}$/)
              .optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const path = writablePath(body.path)
          const result = await nameSpeakers(
            {
              git,
              afterCommit: (space, p, commit) => afterCommit(deps, space, p, commit),
              transcriptBusy: (id) => meetings.sessions.cleanupRunning(id),
            },
            principal,
            { ...body, path },
          )
          return c.json(result)
        },
      )
      /** A meeting note and its transcript, raw notes and kept audio, for anyone who can edit it. */
      .post(
        '/delete',
        valid(
          'json',
          z.object({
            space: z.string().min(1),
            path: PathParam,
            /** The note as the member saw it; a note changed since is refused (409). */
            blobOid: z
              .string()
              .regex(/^[0-9a-f]{40}$/)
              .optional(),
          }),
        ),
        async (c) => {
          const principal = c.get('principal')
          const body = c.req.valid('json')
          assertAccess(principal, body.space)
          const result = await deleteMeeting(
            {
              git,
              audioStore: meetings.audioStore,
              sessions,
              uploads: meetings.uploads,
              writablePath,
              afterCommit: (space, p, commit) => afterCommit(deps, space, p, commit),
              commentRemovals: (space, p) => commentRemovals(deps.index, space, [p]),
            },
            principal,
            { ...body, via: viaFor(principal) },
          )
          return c.json(result)
        },
      )
      .post(
        '/chat',
        valid(
          'json',
          z.object({
            question: z.string().trim().min(1).max(4000),
            scope: z
              .object({
                space: z.string().min(1).optional(),
                meetingPath: PathParam.optional(),
                folder: z.string().optional(),
                person: z.string().optional(),
                company: z.string().optional(),
              })
              .default({}),
          }),
        ),
        async (c) => {
          const { question, scope } = c.req.valid('json')
          const { answer, citations } = await meetings.chat.ask(c.get('principal'), {
            question,
            scope: {
              ...withoutUndefined(scope),
              meetingsOnly: deps.config.APP_EDITION === 'voice',
            },
          })
          return c.json({ answer, citations })
        },
      )
  )
}

/** Drops absent keys, for options typed with exactOptionalPropertyTypes. */
function withoutUndefined<T extends Record<string, unknown>>(
  obj: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>
  }
}
