// Turns a Hotsauce slides Doc into a branded PowerPoint (.pptx) deck via crates/office.

import { plainWikiLinks, splitSlides } from '@hotsauce/format'
import type { DownloadInputs, ReadyImage } from './inputs'
import { type Block, docModel, type Inline, type LinkResolver } from './model'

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

interface BodyContext {
  quoted: boolean
  list: PptxPara['list']
  level: number
  prefix?: string
  ordinal?: number
}

// The writer uses fixed 18pt body text with 8pt paragraph spacing and at least
// 24pt per table row. Keep large blocks editable on continuation slides.
function paginate(slide: PptxSlide): PptxSlide[] {
  const pages: PptxSlide[] = []
  let pending: PptxBlock[] = []
  const emit = (blocks: PptxBlock[]) => {
    const first = pages.length === 0
    pages.push({
      title: slide.title,
      subtitle: first ? slide.subtitle : [],
      blocks,
      notes: first ? slide.notes : [],
    })
  }
  for (const block of slide.blocks) {
    if (block.type === 'table' && block.rows.length > 12) {
      if (pending.length) emit(pending)
      pending = []
      const [header, ...rows] = block.rows
      if (header) {
        for (let i = 0; i < rows.length; i += 11) {
          emit([{ type: 'table', rows: [header, ...rows.slice(i, i + 11)] }])
        }
      }
    } else if ((block.type === 'text' || block.type === 'quote') && block.paragraphs.length > 10) {
      if (pending.length) emit(pending)
      pending = []
      for (let i = 0; i < block.paragraphs.length; i += 10) {
        emit([{ type: block.type, paragraphs: block.paragraphs.slice(i, i + 10) }])
      }
    } else {
      pending.push(block)
    }
  }
  if (!pages.length) return [slide]
  if (pending.length) emit(pending)
  return pages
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

  const slides: PptxSlide[] = slideEntries.flatMap((entry, slideIdx) => {
    const parsed = docModel(entry.body, title, link)
    let slideTitle: PptxRun[] = []
    let subtitle: PptxRun[] = []
    const blocks: PptxBlock[] = []
    const ordinals = new Map<PptxPara, number>()
    const addParagraph = (runs: PptxRun[], context?: BodyContext) => {
      const type = context?.quoted ? 'quote' : 'text'
      const para: PptxPara = { level: context?.level ?? 0, list: context?.list ?? 'none', runs }
      if (context?.ordinal !== undefined) ordinals.set(para, context.ordinal)
      else if (para.list === 'number') para.list = 'none'
      const previous = blocks.at(-1)
      if (previous?.type === type) previous.paragraphs.push(para)
      else blocks.push({ type, paragraphs: [para] })
    }

    const emitImages = (images: { src: string; alt: string }[]) => {
      for (const img of images) {
        const id = registerImage(img.src)
        if (id !== null) {
          blocks.push({ type: 'image', media: id, alt: img.alt })
        } else if (img.alt) {
          addParagraph([{ text: img.alt, italic: true }])
        }
      }
    }

    // Visit nested blocks in place. Only top-level headings can become slide titles.
    const addBlock = (block: Block, context?: BodyContext) => {
      switch (block.t) {
        case 'heading':
        case 'para': {
          const { runs, images } = runsFromInlines(block.inlines)
          const hasText = plainText(runs).length > 0
          if (context?.prefix) runs.unshift({ text: context.prefix })
          if (
            !context &&
            block.t === 'heading' &&
            !slideTitle.length &&
            (block.level <= 2 || block === parsed.blocks[0])
          ) {
            slideTitle = runs
          } else if (
            !context &&
            slideIdx === 0 &&
            !subtitle.length &&
            (block.t === 'heading'
              ? block.level <= 3
              : slideTitle.length > 0 &&
                !blocks.length &&
                !images.length &&
                hasText &&
                parsed.blocks.length <= 2)
          ) {
            subtitle = runs
          } else if (hasText || context?.prefix) {
            addParagraph(
              block.t === 'heading' ? runs.map((r) => ({ ...r, bold: true })) : runs,
              context,
            )
          }
          emitImages(images)
          break
        }
        case 'list': {
          const level = context && context.list !== 'none' ? Math.min(context.level + 1, 5) : 0
          for (const [index, item] of block.items.entries()) {
            const checkbox = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : ''
            for (const [i, child] of item.blocks.entries()) {
              addBlock(child, {
                quoted: context?.quoted ?? false,
                level,
                list: block.ordered ? 'number' : 'bullet',
                ...(block.ordered && i === 0 ? { ordinal: block.start + index } : {}),
                prefix: i === 0 ? checkbox : '',
              })
            }
          }
          break
        }
        case 'quote': {
          for (const inner of block.blocks) {
            addBlock(inner, { quoted: true, list: 'none', level: 0 })
          }
          break
        }
        case 'code': {
          if (block.text.trim()) blocks.push({ type: 'code', text: block.text })
          break
        }
        case 'table': {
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
            addParagraph([{ text: `${task.done ? '☑' : '☐'} ${task.title}` }], context)
          }
          break
        }
        case 'rule':
          break
      }
    }

    for (const block of parsed.blocks) addBlock(block)

    const notes = plainWikiLinks(entry.notes)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)

    const pages = paginate({ title: slideTitle, subtitle, blocks, notes })
    // The Office writer starts native numbering at one in each text shape. Where that
    // would restart a list, carry the source ordinal as an editable run instead.
    for (const page of pages) {
      for (const block of page.blocks) {
        if (block.type !== 'text' && block.type !== 'quote') continue
        const next = new Map<number, number>()
        for (const para of block.paragraphs) {
          const ordinal = ordinals.get(para)
          if (ordinal === undefined) continue
          if (block.type === 'text' && ordinal === (next.get(para.level) ?? 1)) {
            next.set(para.level, ordinal + 1)
          } else {
            para.list = 'none'
            para.runs.unshift({ text: `${ordinal}. ` })
          }
        }
      }
    }
    return pages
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
