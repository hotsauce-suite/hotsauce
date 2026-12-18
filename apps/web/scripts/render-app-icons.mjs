// Draws the app icon looks members can pick (docs/PLAN-app-icon.md) from public/favicon.svg into
// public/icons/<look>/. Run by hand after changing the favicon or a look's colours:
//   node apps/web/scripts/render-app-icons.mjs
// Needs Playwright's Chromium (PLAYWRIGHT_CHROMIUM_PATH points at another one). Writes, per look:
//
// - tile.svg: the rounded tile with the bottle, for the browser tab and the Settings picker.
// - icon-192.png, icon-512.png: the same, for installed apps (transparent corners).
// - favicon-64.png: the tab icon for browsers that skip SVG ones (older Safari).
// - apple-touch-icon.png (180) and icon-maskable-512.png: full squares, since iOS and Android
//   cut their own shape; the maskable one keeps the bottle inside the safe zone.
//
// The Mac app draws the same looks itself (ProductMark.appIcon(pixels:look:)); keep the colours
// here and in AppIconBridge.Look (apps/dictate-mac) the same. Standard is render-icons.mjs's files.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const pub = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const favicon = readFileSync(join(pub, 'favicon.svg'), 'utf8')
// The bottle's shapes without the <svg> wrapper and its <title>.
const bottle = favicon
  .replace(/^<svg[^>]*>/, '')
  .replace(/<\/svg>\s*$/, '')
  .replace(/<title>[^<]*<\/title>/, '')

/** Each look: tile colour, a glow from below (colour, opacity), a darker outline on dark tiles. */
export const LOOKS = {
  warm: { tile: '#fff4e2', glow: ['#f3a061', 0.9], outline: null },
  dark: { tile: '#16262d', glow: ['#a94e26', 0.55], outline: '#0b1418' },
  spruce: { tile: '#1f4d3a', glow: null, ring: '#2c6a50', outline: '#0b1418' },
  plain: { tile: '#fff4e2', glow: null, outline: null },
  autumn: { tile: '#e2a740', glow: ['#a94e26', 0.5], outline: null },
  winter: { tile: '#16262d', glow: ['#a94e26', 0.55], outline: '#0b1418', snow: true },
  voice: { tile: '#fff4e2', glow: ['#f3a061', 0.9], outline: null, micBadge: true },
}

/** The look as one SVG on a 64 unit square: `radius` rounds the tile, `mark` sizes the bottle. */
export function tileSvg(name, { radius = 14, mark = 0.9 } = {}) {
  const look = LOOKS[name]
  const art = look.outline
    ? bottle.replaceAll('stroke="#16262d"', `stroke="${look.outline}"`)
    : bottle
  const k = mark
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>${look.micBadge ? 'Hotsauce Voice' : 'Hotsauce'}</title>`,
    `<defs><clipPath id="t"><rect width="64" height="64" rx="${radius}"/></clipPath>`,
  ]
  if (look.glow) {
    parts.push(
      `<radialGradient id="g" cx="32" cy="54" r="46" gradientUnits="userSpaceOnUse">`,
      `<stop offset="0" stop-color="${look.glow[0]}" stop-opacity="${look.glow[1]}"/>`,
      `<stop offset="1" stop-color="${look.glow[0]}" stop-opacity="0"/></radialGradient>`,
    )
  }
  parts.push('</defs><g clip-path="url(#t)">', `<rect width="64" height="64" fill="${look.tile}"/>`)
  if (look.glow) parts.push('<rect width="64" height="64" fill="url(#g)"/>')
  if (look.ring) parts.push(`<circle cx="32" cy="35" r="24" fill="${look.ring}"/>`)
  if (look.snow) {
    // A drift along the tile's top edge with a few drips.
    parts.push(
      '<path d="M0 0H64V9C60 11 58 8 55 10C52 12 51 15 49 12C46 9 42 11 38 10C34 9 33 13 30 11C27 9 23 10 20 11C17 12 16 16 14 12C12 9 9 11 6 10C3 9 2 11 0 10Z" fill="#f7faff" stroke="#788caa" stroke-opacity=".43" stroke-width=".4"/>',
    )
  }
  const offset = look.micBadge ? 'translate(-4 -3) ' : ''
  const scale = look.micBadge ? k * 0.88 : k
  parts.push(
    `<g transform="${offset}translate(32 32) scale(${scale}) translate(-32 -32)">${art}</g>`,
  )
  if (look.micBadge) {
    // Crisp deep-ink badge with a white microphone so Voice is unmistakable on phone home screens.
    parts.push(
      '<g transform="translate(46 46)">',
      '<circle r="13.5" fill="#16262d" stroke="#fff4e2" stroke-width="2.4"/>',
      '<rect x="-3.2" y="-7.5" width="6.4" height="10.2" rx="3.2" fill="#fff4e2"/>',
      '<path d="M-6 0.2a6 6 0 0 0 12 0" fill="none" stroke="#fff4e2" stroke-width="2" stroke-linecap="round"/>',
      '<line x1="0" y1="6.2" x2="0" y2="9.2" stroke="#fff4e2" stroke-width="2" stroke-linecap="round"/>',
      '<line x1="-3.4" y1="9.2" x2="3.4" y2="9.2" stroke="#fff4e2" stroke-width="2" stroke-linecap="round"/>',
      '</g>',
    )
  }
  parts.push('</g></svg>')
  return parts.join('')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
  })
  const shoot = async (size, svg, path) => {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `)
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${sized}</body></html>`,
    )
    await page.screenshot({ path, omitBackground: true })
    await page.close()
  }
  try {
    for (const name of Object.keys(LOOKS)) {
      const dir = join(pub, 'icons', name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'tile.svg'), `${tileSvg(name)}\n`)
      await shoot(192, tileSvg(name, { radius: 12.8 }), join(dir, 'icon-192.png'))
      await shoot(512, tileSvg(name, { radius: 12.8 }), join(dir, 'icon-512.png'))
      await shoot(64, tileSvg(name), join(dir, 'favicon-64.png'))
      await shoot(180, tileSvg(name, { radius: 0, mark: 0.86 }), join(dir, 'apple-touch-icon.png'))
      await shoot(512, tileSvg(name, { radius: 0, mark: 0.72 }), join(dir, 'icon-maskable-512.png'))
    }
  } finally {
    await browser.close()
  }
}
