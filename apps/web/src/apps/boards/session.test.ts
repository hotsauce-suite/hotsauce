import { type BoardElement, type BoardScene, mergeScenes } from '@hotsauce/format'
import { describe, expect, it, vi } from 'vitest'
import type { BoardView } from '../../api/boards'
import {
  BoardSession,
  type LocalFile,
  type LocalScene,
  SAVE_DELAY_MS,
  type SessionIO,
} from './session'

function el(id: string, version: number, extra: Partial<BoardElement> = {}): BoardElement {
  return { id, type: 'rectangle', version, versionNonce: 1, ...extra }
}

function view(scene: BoardScene, blobOid: string): BoardView {
  return {
    space: 'team',
    path: 'boards/X.md',
    id: 'X',
    blobOid,
    title: 'T',
    created: '',
    createdBy: 'a@example.test',
    updated: '',
    updatedBy: null,
    scene,
    texts: [],
  }
}

/** A fake server holding one board, and a fake editor. */
function harness(initial: BoardElement[] = []) {
  let server: BoardScene = { elements: initial, appState: {}, files: {} }
  let oid = 1
  const local: LocalScene & { elements: BoardElement[]; files: Record<string, LocalFile> } = {
    elements: [...initial],
    appState: {},
    files: {},
  }
  const timers: Array<() => void> = []
  const statuses: string[] = []
  const uploads: string[] = []
  const io: SessionIO = {
    save: vi.fn(async ({ scene, baseBlobOid }) => {
      const merged = baseBlobOid !== `b${oid}`
      server = merged
        ? mergeScenes(server, scene)
        : { ...scene, appState: { ...server.appState, ...scene.appState } }
      oid++
      return { ...view(server, `b${oid}`), merged, commitOid: `c${oid}` }
    }),
    load: vi.fn(async () => view(server, `b${oid}`)),
    upload: async (f) => {
      uploads.push(f.id)
      return `assets/2026/11/${f.id}.png`
    },
    apply: (elements, _files, appState) => {
      local.elements = elements
      local.appState = { ...local.appState, ...appState } as LocalScene['appState']
    },
    current: () => local,
    onStatus: (s) => statuses.push(s),
    setTimer: (fn) => {
      timers.push(fn)
      return timers.length
    },
    clearTimer: () => {},
  }
  const session = new BoardSession(view(server, `b${oid}`), io)
  return {
    session,
    io,
    local,
    statuses,
    uploads,
    timers,
    remote: () => server,
    /** The commit id of the server's latest save, as a socket event carries it. */
    head: () => `c${oid}`,
    /** Someone else saves directly on the server; answers their commit id. */
    otherSaves: (scene: BoardScene) => {
      server = mergeScenes(server, scene)
      oid++
      return `c${oid}`
    },
  }
}

describe('BoardSession', () => {
  it('ignores changes that save nothing (selection, pointer moves)', () => {
    const h = harness([el('a', 1)])
    h.session.changed()
    expect(h.timers).toHaveLength(0)
    expect(h.session.dirty()).toBe(false)
  })

  it(`saves ${SAVE_DELAY_MS} ms after a real change and becomes clean`, async () => {
    const h = harness()
    h.local.elements.push(el('a', 1))
    h.session.changed()
    expect(h.statuses.at(-1)).toBe('unsaved')
    expect(h.timers).toHaveLength(1)
    await h.session.flush()
    expect(h.io.save).toHaveBeenCalledTimes(1)
    expect(h.remote().elements.map((e) => e.id)).toEqual(['a'])
    expect(h.statuses.at(-1)).toBe('saved')
    expect(h.session.dirty()).toBe(false)
  })

  it('uploads a new image once and saves only its path', async () => {
    const h = harness()
    h.local.elements.push(el('img', 1, { type: 'image', fileId: 'f1' }))
    h.local.files.f1 = { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA' }
    await h.session.flush()
    h.local.elements[0] = el('img', 2, { type: 'image', fileId: 'f1' })
    await h.session.flush()
    expect(h.uploads).toEqual(['f1'])
    expect(h.remote().files).toEqual({
      f1: { mimeType: 'image/png', path: 'assets/2026/11/f1.png' },
    })
    expect(JSON.stringify(h.remote())).not.toContain('data:image')
  })

  it('merges when someone saved in between, keeps both, and shows theirs', async () => {
    const h = harness([el('a', 1)])
    h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
    h.local.elements.push(el('mine', 1))
    await h.session.flush()
    expect(h.local.elements.map((e) => e.id).sort()).toEqual(['a', 'mine', 'theirs'])
    expect(
      h
        .remote()
        .elements.map((e) => e.id)
        .sort(),
    ).toEqual(['a', 'mine', 'theirs'])
    expect(h.session.dirty()).toBe(false)
  })

  it('refresh brings in a remote change and keeps unsaved local work, then saves it', async () => {
    const h = harness([el('a', 1)])
    h.local.elements.push(el('mine', 1))
    h.otherSaves({
      elements: [el('a', 2, { x: 9 } as Partial<BoardElement>)],
      appState: {},
      files: {},
    })
    await h.session.refresh()
    expect(h.local.elements.find((e) => e.id === 'a')).toMatchObject({ version: 2 })
    expect(h.local.elements.map((e) => e.id)).toContain('mine')
    expect(h.session.dirty()).toBe(true)
    await h.session.flush()
    expect(
      h
        .remote()
        .elements.map((e) => e.id)
        .sort(),
    ).toEqual(['a', 'mine'])
  })

  it('a change during a save saves again afterwards', async () => {
    const h = harness()
    h.local.elements.push(el('a', 1))
    const first = h.session.flush()
    h.local.elements.push(el('b', 1))
    void h.session.flush()
    await first
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(h.remote().elements.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('a remote background change is shown and not saved back', async () => {
    const h = harness([el('a', 1)])
    h.local.appState = { viewBackgroundColor: '#ffffff', gridModeEnabled: false }
    h.otherSaves({ elements: [], appState: { viewBackgroundColor: '#ffc9c9' }, files: {} })
    await h.session.refresh()
    expect(h.local.appState.viewBackgroundColor).toBe('#ffc9c9')
    expect(h.session.dirty()).toBe(false)
    expect(h.timers).toHaveLength(0)
  })

  it('sends only the canvas settings it changed, so both people’s changes survive', async () => {
    const h = harness([el('a', 1)])
    h.local.appState = { viewBackgroundColor: '#ffffff', gridModeEnabled: false }
    h.otherSaves({ elements: [], appState: { viewBackgroundColor: '#ffc9c9' }, files: {} })
    h.local.appState = { viewBackgroundColor: '#ffffff', gridModeEnabled: true }
    await h.session.flush()
    expect(h.io.save).toHaveBeenCalledWith(
      expect.objectContaining({
        scene: expect.objectContaining({ appState: { gridModeEnabled: true } }),
      }),
    )
    expect(h.remote().appState).toEqual({ viewBackgroundColor: '#ffc9c9', gridModeEnabled: true })
    expect(h.local.appState.viewBackgroundColor).toBe('#ffc9c9')
  })

  it('a fresh board opened in the editor (its default settings) has nothing to save', () => {
    const h = harness([el('a', 1)])
    h.local.appState = { viewBackgroundColor: '#ffffff', gridModeEnabled: false }
    h.session.changed()
    expect(h.timers).toHaveLength(0)
  })

  it('a change from someone else that arrives during a save is fetched after it', async () => {
    const h = harness([el('a', 1)])
    h.local.elements.push(el('mine', 1))
    const saving = h.session.flush()
    h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
    await h.session.refresh()
    await saving
    await vi.waitFor(() => expect(h.local.elements.map((e) => e.id)).toContain('theirs'))
  })

  describe('the socket event of a save made here', () => {
    /** Lets the flush and any refresh it starts finish. */
    const settle = async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
    }

    it('during the save: no reload once the save answers with that commit', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      // The server broadcasts before it answers the save.
      await h.session.refresh(h.head())
      await saving
      await settle()
      expect(h.io.load).not.toHaveBeenCalled()
      expect(h.session.dirty()).toBe(false)
    })

    it('someone else’s commit during the save still reloads', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      const theirs = h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
      await h.session.refresh(theirs)
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
      expect(h.local.elements.map((e) => e.id)).toContain('theirs')
    })

    it('our commit and someone else’s during the save reloads', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      await h.session.refresh(h.head())
      const theirs = h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
      await h.session.refresh(theirs)
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
      expect(h.local.elements.map((e) => e.id)).toContain('theirs')
    })

    it('an event after the save with another commit reloads, as before', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      await h.session.flush()
      const theirs = h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
      await h.session.refresh(theirs)
      expect(h.io.load).toHaveBeenCalledTimes(1)
      expect(h.local.elements.map((e) => e.id)).toContain('theirs')
    })

    it('our own event arriving after the save answered reads once and changes nothing', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      await h.session.flush()
      const base = h.session.baseBlobOid
      await h.session.refresh(h.head())
      expect(h.io.load).toHaveBeenCalledTimes(1)
      expect(h.session.baseBlobOid).toBe(base)
      expect(h.local.elements.map((e) => e.id)).toEqual(['a', 'mine'])
      expect(h.session.dirty()).toBe(false)
    })

    it('a late event of an earlier run’s save, held by the next save, still reloads', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('one', 1))
      await h.session.flush()
      const late = h.head()
      h.local.elements.push(el('two', 1))
      const saving = h.session.flush()
      await h.session.refresh(late)
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
    })

    it('a refresh without a commit id (a reconnect) during the save reloads', async () => {
      const h = harness([el('a', 1)])
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      await h.session.refresh(h.head())
      await h.session.refresh()
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
    })

    it('a failed save reloads', async () => {
      const h = harness([el('a', 1)])
      h.io.save = vi.fn(async () => {
        throw new Error('offline')
      })
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      await h.session.refresh(h.head())
      await expect(saving).rejects.toThrow('offline')
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
    })

    it('a merged save reloads', async () => {
      const h = harness([el('a', 1)])
      h.otherSaves({ elements: [el('theirs', 1)], appState: {}, files: {} })
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      await h.session.refresh(h.head())
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
    })

    it('a save that answers no commit id (an older server) reloads', async () => {
      const h = harness([el('a', 1)])
      const save = h.io.save
      h.io.save = vi.fn(async (input) => {
        const { commitOid: _drop, ...rest } = await save(input)
        return rest
      })
      h.local.elements.push(el('mine', 1))
      const saving = h.session.flush()
      await h.session.refresh(h.head())
      await saving
      await settle()
      expect(h.io.load).toHaveBeenCalledTimes(1)
    })

    it('two saves back to back, each with its own event held, skip the reload', async () => {
      const h = harness([el('a', 1)])
      const save = h.io.save
      let release = () => {}
      // Each save answers only when released, so its event arrives while it is in flight.
      h.io.save = vi.fn(async (input) => {
        const res = await save(input)
        await new Promise<void>((r) => {
          release = r
        })
        return res
      })
      h.local.elements.push(el('one', 1))
      const first = h.session.flush()
      await h.session.refresh(h.head())
      h.local.elements.push(el('two', 1))
      void h.session.flush()
      await settle()
      release()
      await first
      await settle()
      await h.session.refresh(h.head())
      release()
      await settle()
      expect(h.remote().elements.map((e) => e.id)).toEqual(['a', 'one', 'two'])
      expect(h.io.save).toHaveBeenCalledTimes(2)
      expect(h.io.load).not.toHaveBeenCalled()
    })
  })

  it('closing during a save still saves the change made meanwhile', async () => {
    const h = harness()
    h.local.elements.push(el('a', 1))
    void h.session.flush()
    h.local.elements.push(el('b', 1))
    await h.session.closeAfterFlush()
    expect(h.remote().elements.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('saves deleted shapes small and never an iframe', async () => {
    const h = harness()
    h.local.elements.push(
      el('gone', 3, { isDeleted: true, points: [[0, 0]] } as Partial<BoardElement>),
      el('frame', 1, { type: 'iframe' }),
    )
    await h.session.flush()
    expect(h.remote().elements).toEqual([
      { id: 'gone', type: 'rectangle', version: 3, versionNonce: 1, isDeleted: true },
    ])
  })

  it('reports a failed save', async () => {
    const h = harness()
    h.io.save = vi.fn(async () => {
      throw new Error('offline')
    })
    h.local.elements.push(el('a', 1))
    await expect(h.session.flush()).rejects.toThrow('offline')
    expect(h.statuses.at(-1)).toBe('error')
    expect(h.session.dirty()).toBe(true)
  })
})
