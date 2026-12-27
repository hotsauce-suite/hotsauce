import { describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { TreeStore } from '../state/treeStore'
import { mockApi, server } from '../test/mockServer'
import { convertFile, imageToken, importFiles, linkImages, UnsupportedImport } from './importDoc'

const file = (name: string, content: BlobPart, type = '') => new File([content], name, { type })

describe('converting a file to a doc', () => {
  it('takes markdown exactly as written, named from its heading', async () => {
    const md = '---\ntags: [a]\n---\n\n# Kiln Log\n\n*  odd  spacing kept\n'
    const doc = await convertFile(file('notes.md', md))
    expect(doc.markdown).toBe(md)
    expect(doc.stem).toBe('kiln-log')
    expect(doc.images).toEqual([])
  })

  it('names markdown without a heading from its file name, and adds nothing', async () => {
    const doc = await convertFile(file('Meeting Notes.txt', 'just text\n'))
    expect(doc.markdown).toBe('just text\n')
    expect(doc.stem).toBe('meeting-notes')
  })

  it('converts a Google Docs HTML export, styled spans and all', async () => {
    const html = `<html><head><style>.c1{}</style></head><body>
      <b id="docs-internal-guid-123" style="font-weight:normal">
      <h1>Launch plan</h1>
      <p><span style="font-weight:700">Bold</span> and <span style="font-style:italic">soft</span>.</p>
      <ul><li>One</li><li>Two</li></ul>
      <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
      <img src="data:image/png;base64,iVBORw0KGgo=">
      </b></body></html>`
    const doc = await convertFile(file('export.html', html))
    expect(doc.stem).toBe('launch-plan')
    expect(doc.markdown).toContain('# Launch plan')
    expect(doc.markdown).toContain('**Bold** and *soft*.')
    expect(doc.markdown).toContain('- One\n- Two\n')
    expect(doc.markdown).toMatch(/^\| A +\| B +\|$/m)
    expect(doc.markdown).not.toContain('.c1')
    expect(doc.markdown).toContain(`![](${imageToken(0)})`)
    expect(doc.images).toHaveLength(1)
    expect(doc.images[0]?.type).toBe('image/png')
  })

  it('gives converted HTML without a heading one from the file name', async () => {
    const doc = await convertFile(file('Board memo.htm', '<p>Hello</p>'))
    expect(doc.markdown).toBe('# Board memo\n\nHello\n')
    expect(doc.stem).toBe('board-memo')
  })

  // Word goes through mammoth's browser build, so e2e/import.spec.ts covers it in a real browser.

  it('refuses files it can’t read, saying which', async () => {
    await expect(convertFile(file('deck.pdf', 'x'))).rejects.toBeInstanceOf(UnsupportedImport)
  })

  it('links uploaded images in place of their tokens', () => {
    expect(linkImages(`![](${imageToken(0)}) ![](${imageToken(1)})`, ['../a.png', 'b.png'])).toBe(
      '![](../a.png) ![](b.png)',
    )
  })
})

describe('importing a doc with pictures', () => {
  it('uploads all its pictures in one request and links each where it was', async () => {
    // Three different 1-byte "pictures", so each link can be checked against its bytes.
    const pics = ['AQ==', 'Ag==', 'Aw==']
    const html = `<h1>Pictures</h1>${pics
      .map((b64, i) => `<p>Picture ${i}</p><img src="data:image/png;base64,${b64}">`)
      .join('')}`
    const uploads: number[] = []
    const onRequest = async ({ request }: { request: Request }) => {
      if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/assets')) return
      uploads.push((await request.clone().formData()).getAll('file').length)
    }
    server.events.on('request:start', onRequest)
    vi.spyOn(api, 'tree').mockResolvedValue([])
    try {
      const result = await importFiles([file('pictures.html', html, 'text/html')], {
        space: 'team',
        dir: 'docs',
        tree: new TreeStore(),
      })
      expect(result.errors).toEqual([])
      expect(uploads).toEqual([3])
      const [path] = result.paths
      const space = mockApi().repo.space('team')
      const text = space.files.get(path ?? '') ?? ''
      const links = [...text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1] ?? '')
      expect(links).toHaveLength(3)
      // Each picture follows its own caption, and its link holds its own bytes.
      for (const [i, link] of links.entries()) {
        expect(text.indexOf(`Picture ${i}`)).toBeLessThan(text.indexOf(link))
        const asset = space.binaries.get(link.replace(/^(\.\.\/)+/, ''))
        const bytes = new Uint8Array(await new Blob([asset?.bytes ?? '']).arrayBuffer())
        expect([...bytes]).toEqual([i + 1])
      }
    } finally {
      server.events.removeListener('request:start', onRequest)
      vi.restoreAllMocks()
    }
  })
})
