import {
  encodeTarget,
  extractWikiLinks,
  isCommentPath,
  linkName,
  linkSlug,
  newId,
  parseFrontmatter,
  rewriteTitle,
  rewriteWikiLinks,
  rewriteWikiPaths,
  SPACE_LAYOUT,
  taskIdOf,
  transcriptPathFor,
  type WikiLink,
} from '@hotsauce/format'
import { Hono } from 'hono'
import { z } from 'zod'
import { commentRemovals } from '../comments/index.js'
import { HotsauceError } from '../errors.js'
import type { Change, GitStore } from '../git/index.js'
import { type Index, isIndexable } from '../index/index.js'
import { TEAM_SPACE } from '../spaces/index.js'
import { type AppDeps, type AppEnv, authorOf } from './env.js'
import { linkCandidatePattern, rewriteLinksToMoved } from './links.js'
import {
  afterCommit,
  createFiles,
  isAtOrUnder,
  MAX_CREATE_FILES,
  readablePath,
  saveFile,
  writablePath,
} from './save.js'
import { viaFor } from './tokens.js'
import { PathParam, valid } from './validate.js'

/** Files per `git cat-file --batch` when a move looks for links into what moved. */
const BATCH_READ_SIZE = 500

export function fileRoutes(deps: AppDeps) {
  const { git, syncer } = deps
  return new Hono<AppEnv>()
    .basePath('/spaces/:space')
    .get('/tree', valid('query', z.object({ dir: z.string().optional() })), async (c) => {
      const { dir } = c.req.valid('query')
      return c.json(await git.listTree(c.req.param('space'), dir || undefined))
    })
    .get(
      '/file',
      valid('query', z.object({ path: PathParam, ref: z.string().min(1).optional() })),
      async (c) => {
        const space = c.req.param('space')
        const { path: rawPath, ref } = c.req.valid('query')
        const path = readablePath(rawPath)
        const file = await git.readFile(space, path, ref)
        return c.json({ content: file.content, blobOid: file.blobOid })
      },
    )
    .put(
      '/file',
      valid(
        'json',
        z.object({
          path: PathParam,
          content: z.string(),
          baseBlobOid: z.string().min(1).optional(),
          /** Create the file only: refuse (409) if something is already at `path`. */
          createOnly: z.boolean().optional(),
          message: z.string().optional(),
          label: z.string().optional(),
        }),
      ),
      async (c) => {
        const body = c.req.valid('json')
        const principal = c.get('principal')
        const result = await saveFile(deps, {
          space: c.req.param('space'),
          author: authorOf(principal),
          via: viaFor(principal),
          ...body,
        })
        return result.status === 'conflict' ? c.json(result, 409) : c.json(result, 200)
      },
    )
    .post(
      '/import',
      valid(
        'json',
        z.object({
          /** New files, created in one commit; a taken name gets the next free `name-N` (save.ts). */
          files: z
            .array(z.object({ path: PathParam, content: z.string() }))
            .min(1)
            .max(MAX_CREATE_FILES),
        }),
      ),
      async (c) => {
        const principal = c.get('principal')
        const result = await createFiles(deps, {
          space: c.req.param('space'),
          files: c.req.valid('json').files,
          author: authorOf(principal),
          via: viaFor(principal),
        })
        return c.json(result)
      },
    )
    .delete('/file', valid('json', z.object({ path: PathParam })), async (c) => {
      const space = c.req.param('space')
      const path = writablePath(c.req.valid('json').path)
      if (isAtOrUnder(path, SPACE_LAYOUT.trash)) {
        throw new HotsauceError('bad_request', `${path} is already in the trash`)
      }
      const oid = await moveToTrash(git, space, path, authorOf(c.get('principal')), {
        index: deps.index,
      })
      await syncer.afterHeadChanged(space)
      return c.json({ oid })
    })
    .post('/move', valid('json', z.object({ from: PathParam, to: PathParam })), async (c) => {
      const space = c.req.param('space')
      const body = c.req.valid('json')
      const from = writablePath(body.from)
      const to = writablePath(body.to)
      const { oid } = await git.move(
        space,
        from,
        to,
        authorOf(c.get('principal')),
        async (headOid) => [
          ...(await linksInto(git, space, from, to, headOid, (names) =>
            deps.mentions.opens(c.get('principal'), { space, path: from }, names),
          )),
          ...(await transcriptFollows(git, space, from, to, headOid)),
        ],
      )
      await syncer.afterHeadChanged(space)
      return c.json({ oid })
    })
    .post(
      '/share-to-team',
      valid('json', z.object({ path: PathParam, toFolder: z.string() })),
      async (c) => {
        const space = c.req.param('space')
        // canAccess already limits a personal space to its owner.
        if (space === TEAM_SPACE) {
          throw new HotsauceError('bad_request', 'Only docs in your personal space can be shared')
        }
        const body = c.req.valid('json')
        const path = writablePath(body.path)
        const name = path.slice(path.lastIndexOf('/') + 1)
        const folder = body.toFolder.replace(/^\/+|\/+$/g, '')
        const teamPath = writablePath(folder ? `${folder}/${name}` : name)
        await git.moveAcrossSpaces(
          { space, path },
          { space: TEAM_SPACE, path: teamPath },
          authorOf(c.get('principal')),
        )
        await Promise.all([syncer.afterHeadChanged(TEAM_SPACE), syncer.afterHeadChanged(space)])
        return c.json({ teamPath })
      },
    )
    .post('/folder', valid('json', z.object({ path: PathParam })), async (c) => {
      const space = c.req.param('space')
      const folder = writablePath(c.req.valid('json').path)
      const path = `${folder}/.gitkeep`
      const result = await git.commit(space, {
        changes: [{ path, content: '' }],
        author: authorOf(c.get('principal')),
        message: `docs: create folder "${folder}"`,
      })
      await afterCommit(deps, space, path, result)
      if (result.status === 'conflict') throw new HotsauceError('internal', 'Unexpected conflict')
      return c.json({ oid: result.oid })
    })
}

/**
 * Deleting moves to `.trash/<YYYY-MM-DD>/<path>`. A second delete of that path that day goes to
 * `.trash/<YYYY-MM-DD>-<id8>/<path>`: the suffix is on the folder, so the file keeps its name and
 * a meeting note's transcript, named in its frontmatter, still sits beside it. The conversation
 * under a deleted item is deleted with it (history keeps both).
 */
export async function moveToTrash(
  git: GitStore,
  space: string,
  path: string,
  author: ReturnType<typeof authorOf>,
  opts: {
    via?: string | undefined
    /** With the index, the conversations under what is deleted go in the same commit (§27.1). */
    index?: Pick<Index, 'getFile' | 'listFiles' | 'filesById'>
  } = {},
): Promise<string> {
  const day = new Date().toISOString().slice(0, 10)
  const target = `${SPACE_LAYOUT.trash}/${day}/${path}`
  const moveTo = async (to: string) =>
    (
      await git.move(
        space,
        path,
        to,
        author,
        async (headOid) => [
          ...(await transcriptFollows(git, space, path, to, headOid)),
          ...(opts.index ? commentRemovals(opts.index, space, [path]) : []),
        ],
        { via: opts.via },
      )
    ).oid
  try {
    return await moveTo(target)
  } catch (err) {
    if (!(err instanceof HotsauceError && err.code === 'conflict')) throw err
    return await moveTo(`${SPACE_LAYOUT.trash}/${day}-${newId().slice(-8)}/${path}`)
  }
}

const stemOf = (path: string) =>
  linkName(path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, ''))

/** A task's title is in its frontmatter and can hold links; no other file's title is read for them. */
const titleWithLinks = (content: string, path: string): string => {
  if (!taskIdOf(path)) return ''
  try {
    const { title } = parseFrontmatter(content).data
    return typeof title === 'string' && title.includes('[[') ? title : ''
  } catch {
    return ''
  }
}
const inTitleToo = (content: string, path: string, rewrite: (title: string) => string): string =>
  titleWithLinks(content, path) === '' ? content : rewriteTitle(content, rewrite)

/**
 * The other markdown files in the space with links into `from`, rewritten to point at `to`.
 * Runs inside GitStore.move, under the space lock, so HEAD is `headOid`, the commit the move is
 * based on. One `git grep` there narrows the files to read and parse to those that could hold such
 * a link (`linkCandidatePattern`); when it can't, every file is read, as before.
 */
export async function linksInto(
  git: GitStore,
  space: string,
  from: string,
  to: string,
  headOid: string,
  /** Which of these names, as double-bracket links, open the moved file (Mentions.opens). */
  opens?: (names: string[]) => Promise<Set<string>>,
): Promise<Change[]> {
  // A renamed file is no longer found by its old name, so links that relied on it get its path.
  const oldStem = stemOf(from)
  const renamed = opens !== undefined && /\.md$/i.test(from) && oldStem !== stemOf(to)
  const byOldName = (link: WikiLink) =>
    !link.target.includes('/') &&
    (linkSlug(link.target) === oldStem || linkName(link.target) === oldStem)
  const named = new Map<string, { path: string; content: string }>()
  const names = new Set<string>()
  const pattern = linkCandidatePattern(from)
  const [entries, matching] = await Promise.all([
    git.listAll(space),
    pattern === null ? null : git.grepPaths(space, headOid, pattern).catch(() => null),
  ])
  const candidates = entries
    // Comments are written only by the Comments service, so their text is never rewritten.
    .filter((e) => isIndexable(e.path) && !isCommentPath(e.path) && !isAtOrUnder(e.path, from))
    .filter((e) => matching === null || matching.has(e.path))
  const changes: Change[] = []
  // One `cat-file --batch` per chunk instead of two git processes per file; chunks bound memory.
  for (let i = 0; i < candidates.length; i += BATCH_READ_SIZE) {
    const chunk = candidates.slice(i, i + BATCH_READ_SIZE)
    // A batch whose output is too big for one read (a chunk of very large files) falls back to
    // reading each file on its own, so a move never fails where it used to work.
    const blobs = await git
      .readBlobsBatch(
        space,
        chunk.flatMap((e) => (e.oid ? [e.oid] : [])),
      )
      .catch(() => new Map<string, string>())
    for (const { path, oid } of chunk) {
      // Anything the batch missed is read on its own, as before.
      const batched = oid ? blobs.get(oid) : undefined
      const content = batched ?? (await git.readFile(space, path)).content
      const rewritten = inTitleToo(
        rewriteLinksToMoved(content, path, from, to, space),
        path,
        (title) => rewriteWikiPaths(title, { from, to }, space),
      )
      const old = renamed
        ? [
            ...extractWikiLinks(rewritten),
            ...extractWikiLinks(titleWithLinks(rewritten, path), 0),
          ].filter(byOldName)
        : []
      if (old.length > 0) {
        for (const link of old) names.add(link.target)
        named.set(path, { path, content: rewritten })
      }
      if (rewritten !== content) changes.push({ path, content: rewritten })
    }
  }
  if (!opens || names.size === 0) return changes
  const relied = await opens([...names])
  const target = encodeTarget(to.replace(/\.md$/i, ''))
  const out = new Map(changes.map((c) => [c.path, c]))
  for (const { path, content } of named.values()) {
    const byPath = (text: string) =>
      rewriteWikiLinks(text, (link) =>
        byOldName(link) && relied.has(link.target) ? { target, text: link.target } : null,
      )
    const rewritten = inTitleToo(byPath(content), path, byPath)
    if (rewritten !== content) out.set(path, { path, content: rewritten })
  }
  return [...out.values()]
}

/**
 * A meeting note's transcript moves with it, in the same commit: the note names its transcript in
 * frontmatter `transcript`, relative to the note's folder. Anything else that moves (a folder, a
 * doc, a note whose transcript already moves with it or is missing) adds nothing.
 */
export async function transcriptFollows(
  git: GitStore,
  space: string,
  from: string,
  to: string,
  headOid: string,
): Promise<Change[]> {
  if (!from.toLowerCase().endsWith('.md')) return []
  const note = await readOrNull(git, space, from, headOid)
  if (note === null) return []
  const { data } = parseFrontmatter(note)
  if (data.type !== 'meeting') return []
  const oldPath = besideNote(from, transcriptPathFor(from, data))
  const newPath = besideNote(to, transcriptPathFor(to, data))
  if (oldPath === null || newPath === null || oldPath === newPath) return []
  const transcript = await readOrNull(git, space, oldPath, headOid)
  if (transcript === null) return []
  if ((await readOrNull(git, space, newPath, headOid)) !== null) {
    throw new HotsauceError('conflict', `${newPath} already exists in ${space}`)
  }
  return [
    { path: newPath, content: transcript },
    { path: oldPath, content: null },
  ]
}

async function readOrNull(
  git: GitStore,
  space: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    return (await git.readFile(space, path, ref)).content
  } catch (err) {
    if (err instanceof HotsauceError && err.code === 'not_found') return null
    throw err
  }
}

/**
 * A transcript path from a note's frontmatter, only when it is a file beside the note that the
 * API may write: frontmatter is text anyone can edit, so it never gets to name `.hearth/space.yaml`
 * or a file in another folder.
 */
export function besideNote(note: string, transcript: string | null): string | null {
  if (transcript === null) return null
  const folder = note.slice(0, note.lastIndexOf('/') + 1)
  const name = transcript.slice(folder.length)
  if (!transcript.startsWith(folder) || name === '' || name.includes('/') || name.startsWith('.')) {
    return null
  }
  try {
    return writablePath(transcript)
  } catch {
    return null
  }
}
