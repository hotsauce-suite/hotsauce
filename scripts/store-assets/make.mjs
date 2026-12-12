// Chrome Web Store images for the Hotsauce extension: five 1280x800 screenshots, the 440x280
// small promo tile and the 1400x560 marquee. Real screens come from the demo build; the Google
// Meet call and the article are drawn, with the extension's real popup on top.
//
// Usage (from the repo root), with the demo build served on :5192 (see scripts/tour-video):
//   node scripts/store-assets/make.mjs <outDir>
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const out = process.argv[2] ?? 'store-assets'
const B = process.env.STORE_BASE ?? 'http://localhost:5192'
mkdirSync(out, { recursive: true })
const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const logo = readFileSync(here('../../site/public/favicon.svg'), 'utf8')
const exe = process.env.PLAYWRIGHT_CHROMIUM
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM }
  : {}
const browser = await chromium.launch(exe)
const png = (buf) => `data:image/png;base64,${buf.toString('base64')}`

// 1. App screens from the demo, at 2x, without the winter touches, tour or demo pill.
const app = await browser.newContext({
  viewport: { width: 1160, height: 600 },
  deviceScaleFactor: 2,
})
await app.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
  try {
    localStorage.setItem('hotsauce:seasonal', 'off')
    localStorage.setItem('hotsauce:demo-tour-seen', '1')
  } catch {}
  const hide = () => {
    const s = document.createElement('style')
    s.textContent =
      'a[href="https://hotsauce.work"][title^="Everything here is sample data"]{display:none!important}'
    document.documentElement.appendChild(s)
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', hide)
  else hide()
})
const page = await app.newPage()
const shot = async () => png(await page.screenshot())
await page.goto(`${B}/meetings`)
await page.waitForTimeout(2500)
const meetings = await shot()
await page.getByText('Acme kickoff').first().click()
await page.waitForTimeout(2500)
const note = await shot()
await page.goto(`${B}/links`)
await page.waitForTimeout(2000)
await page.getByText('How to run a weekly review that actually sticks').first().click()
await page.waitForTimeout(2500)
const reader = await shot()

// 2. The extension's popup, from its own HTML, in the call and save states.
const popupFile = here('../../apps/extension/static/popup.html')
const popupShot = async (section, fill) => {
  const ctx = await browser.newContext({ deviceScaleFactor: 2, colorScheme: 'light' })
  const p = await ctx.newPage()
  await p.goto(`file://${popupFile}`)
  await p.evaluate(
    ([id, f]) => {
      for (const el of document.querySelectorAll('.product')) el.textContent = 'Hotsauce'
      document.getElementById(id).hidden = false
      document.getElementById('change-server').hidden = false
      for (const [k, v] of Object.entries(f)) document.getElementById(k).textContent = v
    },
    [section, fill],
  )
  const buf = await p.locator('body').screenshot()
  await ctx.close()
  return png(buf)
}
const popupCall = await popupShot('on-call', {})
const popupSave = await popupShot('save', {
  'save-status': 'Saved to Hotsauce',
  'page-title': 'Field notes: running assay kits across three lab sites',
})

// 3. The cards.
const FONTS =
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,700&display=swap">'
const BASE = `*{box-sizing:border-box}body{margin:0;font-family:"DM Sans",sans-serif;color:#16262d;-webkit-font-smoothing:antialiased}
.bg{position:relative;overflow:hidden;background:radial-gradient(120% 90% at 0% 0%,#fff4e2 0%,#fbe7d6 55%,#f6d9cc 100%)}
h1,.name{font-family:"Bricolage Grotesque",sans-serif;font-weight:800;letter-spacing:-.02em;margin:0}
.win{position:absolute;background:#fff;border-radius:14px;box-shadow:0 30px 80px -20px #6b2a1166,0 0 0 1px #16262d1f;overflow:hidden}
.bar{height:38px;background:#efe7dc;display:flex;align-items:center;gap:8px;padding:0 14px;border-bottom:1px solid #16262d14}
.dot{width:11px;height:11px;border-radius:50%}.url{flex:1;margin-left:14px;height:24px;border-radius:12px;background:#fff;font-size:12.5px;color:#46565b;display:flex;align-items:center;padding:0 12px}
.ext{width:24px;height:24px;border-radius:6px;background:#fff;display:grid;place-items:center;box-shadow:0 0 0 2px #a94e26}
.ext svg{width:17px;height:17px}.win img.screen{display:block;width:100%}
.popup{position:absolute;border-radius:10px;box-shadow:0 18px 50px -10px #16262d66,0 0 0 1px #16262d26;overflow:hidden}.popup img{display:block;width:100%}`
const browserBar = (url) =>
  `<div class="bar"><span class="dot" style="background:#ec6a5e"></span><span class="dot" style="background:#f4bf4f"></span><span class="dot" style="background:#61c554"></span><div class="url">${url}</div><div class="ext">${logo}</div></div>`

const card = (title, sub, inner) => `<!doctype html><html><head>${FONTS}<style>${BASE}
.c{width:1280px;height:800px}.head{position:absolute;left:60px;top:46px;right:60px;display:flex;gap:18px;align-items:flex-start}
.head svg{width:54px;height:54px;flex:none;margin-top:2px}h1{font-size:44px;line-height:1.05}.sub{font-size:21px;color:#46565b;margin-top:8px}</style></head>
<body><div class="c bg"><div class="head">${logo}<div><h1>${title}</h1><div class="sub">${sub}</div></div></div>${inner}</div></body></html>`

const frame = (url, body, extra = '') =>
  `<div class="win" style="left:60px;top:186px;width:1160px;height:660px">${browserBar(url)}${body}</div>${extra}`

const meet = `<div style="background:#202124;height:622px;padding:18px;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:12px">
${[
  ['DL', 'Dana Lee', '#3c4a5e'],
  ['AL', 'Ada Lovelace', '#4a3c5e'],
  ['PN', 'Priya Natarajan', '#3c5e52'],
  ['SO', 'Sam Okafor', '#5e4a3c'],
]
  .map(
    ([i, n, c]) =>
      `<div style="background:${c};border-radius:10px;position:relative;display:grid;place-items:center"><div style="width:84px;height:84px;border-radius:50%;background:#ffffff26;color:#fff;font:600 30px 'DM Sans';display:grid;place-items:center">${i}</div><div style="position:absolute;left:14px;bottom:10px;color:#fff;font-size:14px">${n}</div></div>`,
  )
  .join('')}</div>`

const article = `<div style="padding:46px 120px 0;font-family:Georgia,serif;color:#222;height:622px;background:#fff">
<div style="font:600 12px 'DM Sans';letter-spacing:.12em;color:#a94e26">LAB OPERATIONS</div>
<div style="font-size:40px;line-height:1.15;margin:12px 0 10px;max-width:640px">Field notes: running assay kits across three lab sites</div>
<div style="font:14px 'DM Sans';color:#777;margin-bottom:26px">By Jo Rivera · 9 min read</div>
<p style="font-size:19px;line-height:1.65;max-width:620px">What we learned shipping reagents to Boston, Austin and Denver in the same quarter: lead times, cold-chain checks, and the one spreadsheet everybody ended up trusting.</p>
<p style="font-size:19px;line-height:1.65;max-width:620px;color:#444">The first surprise was how much the courier's handoff mattered. Two of our three sites lost a day at the loading dock, every time, until we moved the pickup window an hour earlier.</p></div>`

const cards = {
  '1-meet': card(
    'Take notes on any Google Meet call',
    'Click the Hotsauce icon, then Take notes. No bot joins the call.',
    frame(
      'meet.google.com/abc-defg-hij',
      meet,
      `<div class="popup" style="right:70px;top:236px;width:312px"><img src="${popupCall}"></div>`,
    ),
  ),
  '2-notes': card(
    'Clean notes and a transcript, on your server',
    'When the call ends, notes land in Hotsauce Meetings, in a format your team owns.',
    frame('hotsauce.acme.com/meetings', `<img class="screen" src="${note}">`),
  ),
  '3-save': card(
    'Save any page to read later',
    'One click keeps a clean, readable copy in your saved links.',
    frame(
      'fieldnotes.example.com/assay-kits',
      article,
      `<div class="popup" style="right:70px;top:236px;width:312px"><img src="${popupSave}"></div>`,
    ),
  ),
  '4-read': card(
    'Read, highlight and pick up where you stopped',
    'Highlights and notes are searchable, by you and by Ask.',
    frame('hotsauce.acme.com/links', `<img class="screen" src="${reader}">`),
  ),
  '5-home': card(
    'Every call in one place',
    'See what’s coming up, take notes from Meetings, and ask across every meeting.',
    frame('hotsauce.acme.com/meetings', `<img class="screen" src="${meetings}">`),
  ),
}

const small = `<!doctype html><html><head>${FONTS}<style>${BASE}.t{width:440px;height:280px;padding:34px 30px}
.t svg{width:58px;height:58px}.name{font-size:46px;line-height:1;margin:14px 0 8px}.tag{font-size:17px;line-height:1.3;color:#46565b;max-width:300px}
.pop{position:absolute;right:-26px;bottom:-30px;width:190px;transform:rotate(-6deg);border-radius:10px;box-shadow:0 14px 40px -10px #16262d66,0 0 0 1px #16262d26;overflow:hidden}.pop img{display:block;width:100%}</style></head>
<body><div class="t bg">${logo}<div class="name">Hotsauce</div><div class="tag">Meet notes and saved pages, on your own server</div><div class="pop"><img src="${popupCall}"></div></div></body></html>`

const marquee = `<!doctype html><html><head>${FONTS}<style>${BASE}.m{width:1400px;height:560px;padding:96px 0 0 90px}
.m>svg{width:88px;height:88px}.name{font-size:76px;line-height:1;margin:20px 0 14px}.tag{font-size:25px;line-height:1.35;color:#46565b;max-width:520px}
.shot{position:absolute;left:700px;top:70px;width:760px;transform:rotate(-3deg)}</style></head>
<body><div class="m bg">${logo}<div class="name">Hotsauce</div><div class="tag">Take notes on Google Meet calls and save pages to read later, on your team’s own server.</div>
<div class="win shot" style="position:absolute">${browserBar('hotsauce.acme.com/meetings')}<img class="screen" src="${note}"></div></div></body></html>`

const render = async (html, w, h, name) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
  const p = await ctx.newPage()
  await p.setContent(html, { waitUntil: 'networkidle' })
  await p.evaluate(() => document.fonts.ready)
  await p.screenshot({ path: `${out}/${name}.png`, clip: { x: 0, y: 0, width: w, height: h } })
  await ctx.close()
}
for (const [name, html] of Object.entries(cards))
  await render(html, 1280, 800, `screenshot-${name}`)
await render(small, 440, 280, 'small-promo-440x280')
await render(marquee, 1400, 560, 'marquee-1400x560')
await browser.close()
console.log(`wrote ${out}`)
