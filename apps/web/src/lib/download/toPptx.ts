// Turns a Hotsauce slides Doc into a branded PowerPoint (.pptx) deck via crates/office.

import { splitSlides } from '@hotsauce/format'
import type { DownloadInputs, ReadyImage } from './inputs'
import { type Block, docModel, type Inline, type LinkResolver, type ListEntry } from './model'

export interface PptxRun {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  code?: boolean
  link?: string
}

export interface PptxPara {
  level: number
  list: 'bullet' | 'number' | 'none'
  runs: PptxRun[]
}

export type PptxBlock =
  | { type: 'text'; paragraphs: PptxPara[] }
  | { type: 'quote'; paragraphs: PptxPara[] }
  | { type: 'code'; text: string }
  | { type: 'table'; rows: PptxRun[][][] }
  | { type: 'image'; media: number; alt: string }

export interface PptxSlide {
  title: PptxRun[]
  subtitle: PptxRun[]
  blocks: PptxBlock[]
  notes: string[]
}

export interface PptxMedia {
  name: string
  type: string
  data: string
  width: number
  height: number
}

export interface PptxExportRequest {
  title: string
  brand: {
    orgName: string
    primary: string
    displayFont: string
    uiFont: string
    logo?: number
  }
  slides: PptxSlide[]
  media: PptxMedia[]
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

function runsFromInlines(inlines: Inline[]): {
  runs: PptxRun[]
  images: { src: string; alt: string }[]
} {
  const runs: PptxRun[] = []
  const images: { src: string; alt: string }[] = []
  for (const item of inlines) {
    if (item.t === 'text') {
      if (!item.text) continue
      runs.push({
        text: item.text,
        ...(item.bold ? { bold: true } : {}),
        ...(item.italic ? { italic: true } : {}),
        ...(item.strike ? { strike: true } : {}),
        ...(item.code ? { code: true } : {}),
        ...(item.href ? { link: item.href } : {}),
      })
    } else if (item.t === 'break') {
      runs.push({ text: '\n' })
    } else if (item.t === 'image') {
      images.push({ src: item.src, alt: item.alt })
    }
  }
  return { runs, images }
}

function flattenList(
  items: ListEntry[],
  ordered: boolean,
  level: number,
  out: PptxPara[],
  imagesOut: { src: string; alt: string }[],
): void {
  const listKind: 'bullet' | 'number' = ordered ? 'number' : 'bullet'
  for (const entry of items) {
    const prefix = entry.checked === true ? '☑ ' : entry.checked === false ? '☐ ' : ''
    let usedPrefix = false
    for (const block of entry.blocks) {
      if (block.t === 'para') {
        const { runs, images } = runsFromInlines(block.inlines)
        imagesOut.push(...images)
        if (prefix && !usedPrefix) {
          runs.unshift({ text: prefix })
          usedPrefix = true
        }
        if (runs.some((r) => r.text.trim())) {
          out.push({ level: Math.min(level, 5), list: listKind, runs })
        }
      } else if (block.t === 'list') {
        flattenList(block.items, block.ordered, level + 1, out, imagesOut)
      }
    }
  }
}

function plainText(runs: PptxRun[]): string {
  return runs
    .map((r) => r.text)
    .join('')
    .trim()
}

/** Builds the JSON request crates/office turns into a .pptx file. Pure function for easy testing. */
export function buildPptxRequest(
  markdown: string,
  title: string,
  inputs: DownloadInputs,
  link: LinkResolver,
): PptxExportRequest {
  const media: PptxMedia[] = []
  const mediaIndex = new Map<string, number>()

  const pushReadyImage = (img: ReadyImage, namePrefix: string): number => {
    const idx = media.length
    const ext = img.type === 'jpg' ? 'jpg' : 'png'
    media.push({
      name: `${namePrefix}-${idx + 1}.${ext}`,
      type: img.type === 'jpg' ? 'image/jpeg' : 'image/png',
      data: bytesToBase64(img.bytes),
      width: img.width,
      height: img.height,
    })
    return idx
  }

  const registerImage = (src: string): number | null => {
    const existing = mediaIndex.get(src)
    if (existing !== undefined) return existing
    const img: ReadyImage | null | undefined = inputs.images.get(src)
    if (!img) return null
    const idx = pushReadyImage(img, 'image')
    mediaIndex.set(src, idx)
    return idx
  }

  const logoIdx = inputs.brand.logo ? pushReadyImage(inputs.brand.logo, 'logo') : undefined

  const rawSlides = splitSlides(markdown)
  const slideEntries = rawSlides.length > 0 ? rawSlides : [{ body: `# ${title}`, notes: '' }]

  const slides: PptxSlide[] = slideEntries.map((entry, slideIdx) => {
    const parsed = docModel(entry.body, title, link)
    let slideTitle: PptxRun[] = []
    let subtitle: PptxRun[] = []
    const blocks: PptxBlock[] = []
    let pendingParas: PptxPara[] = []

    const flushParas = () => {
      if (pendingParas.length > 0) {
        blocks.push({ type: 'text', paragraphs: pendingParas })
        pendingParas = []
      }
    }

    const emitImages = (images: { src: string; alt: string }[]) => {
      for (const img of images) {
        const id = registerImage(img.src)
        if (id !== null) {
          flushParas()
          blocks.push({ type: 'image', media: id, alt: img.alt })
        } else if (img.alt) {
          pendingParas.push({ level: 0, list: 'none', runs: [{ text: img.alt, italic: true }] })
        }
      }
    }

    const addBlock = (block: Block, isFirstBlock: boolean) => {
      switch (block.t) {
        case 'heading': {
          const { runs, images } = runsFromInlines(block.inlines)
          if (slideTitle.length === 0 && (block.level <= 2 || isFirstBlock)) {
            slideTitle = runs
          } else if (slideIdx === 0 && subtitle.length === 0 && block.level <= 3) {
            subtitle = runs
          } else if (plainText(runs)) {
            pendingParas.push({
              level: 0,
              list: 'none',
              runs: runs.map((r) => ({ ...r, bold: true })),
            })
          }
          emitImages(images)
          break
        }
        case 'para': {
          const { runs, images } = runsFromInlines(block.inlines)
          const hasText = plainText(runs).length > 0
          if (
            slideIdx === 0 &&
            slideTitle.length > 0 &&
            subtitle.length === 0 &&
            blocks.length === 0 &&
            pendingParas.length === 0 &&
            images.length === 0 &&
            hasText &&
            parsed.blocks.length <= 2
          ) {
            subtitle = runs
          } else if (hasText) {
            pendingParas.push({ level: 0, list: 'none', runs })
          }
          emitImages(images)
          break
        }
        case 'list': {
          const listImages: { src: string; alt: string }[] = []
          flattenList(block.items, block.ordered, 0, pendingParas, listImages)
          emitImages(listImages)
          break
        }
        case 'quote': {
          flushParas()
          const quoteParas: PptxPara[] = []
          const quoteImages: { src: string; alt: string }[] = []
          for (const inner of block.blocks) {
            if (inner.t === 'para') {
              const { runs, images } = runsFromInlines(inner.inlines)
              quoteImages.push(...images)
              if (plainText(runs)) quoteParas.push({ level: 0, list: 'none', runs })
            } else if (inner.t === 'list') {
              flattenList(inner.items, inner.ordered, 0, quoteParas, quoteImages)
            }
          }
          if (quoteParas.length > 0) blocks.push({ type: 'quote', paragraphs: quoteParas })
          emitImages(quoteImages)
          break
        }
        case 'code': {
          flushParas()
          if (block.text.trim()) blocks.push({ type: 'code', text: block.text })
          break
        }
        case 'table': {
          flushParas()
          const tableImages: { src: string; alt: string }[] = []
          const rows = block.rows.map((row) =>
            row.map((cell) => {
              const { runs, images } = runsFromInlines(cell)
              tableImages.push(...images)
              return runs
            }),
          )
          if (rows.length > 0) blocks.push({ type: 'table', rows })
          emitImages(tableImages)
          break
        }
        case 'tasks': {
          const lines = inputs.tasks.get(block.source) ?? []
          for (const task of lines) {
            pendingParas.push({
              level: 0,
              list: 'none',
              runs: [{ text: `${task.done ? '☑' : '☐'} ${task.title}` }],
            })
          }
          break
        }
        case 'rule':
          break
      }
    }

    for (const [i, b] of parsed.blocks.entries()) addBlock(b, i === 0)
    flushParas()

    const notes = entry.notes
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)

    return { title: slideTitle, subtitle, blocks, notes }
  })

  return {
    title,
    brand: {
      orgName: inputs.brand.orgName,
      primary: inputs.brand.primary,
      displayFont: inputs.brand.displayFont,
      uiFont: inputs.brand.uiFont,
      ...(logoIdx !== undefined ? { logo: logoIdx } : {}),
    },
    slides,
    media,
  }
}

/** Builds a `.pptx` byte buffer from a Hotsauce slides Doc using crates/office. */
export async function toPptx(
  markdown: string,
  title: string,
  inputs: DownloadInputs,
  link: LinkResolver,
): Promise<Uint8Array<ArrayBuffer>> {
  const request = buildPptxRequest(markdown, title, inputs, link)
  const { writePptx } = await import('../office/readOffice')
  return writePptx(request)
}
