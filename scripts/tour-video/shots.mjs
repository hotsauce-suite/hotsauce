import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The tour's browser shots. Each gets the helpers from rec.mjs and calls startCapture()
// once the page is ready, so sign-in and loading never show up on film.
const B = process.env.TOUR_BASE ?? 'http://localhost:5191'

export const shots = {
  // The rail, then every app grouped in the grid, found by typing, then ⌘K.
  async allApps({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/today`)
    await page.getByTestId('today-greeting').waitFor()
    await wait(1800)
    await startCapture()
    await moveTo(700, 450, 10)
    await wait(500)
    await point(page.getByTestId('app-switch-docs'), { ms: 700 })
    await wait(400)
    await point(page.getByTestId('app-switch-meetings'), { ms: 500 })
    await wait(500)
    await click(page.getByTestId('launcher-button'), { after: 1300 })
    await point(page.getByTestId('launcher'), { ms: 700, fx: 0.5, fy: 0.45 })
    await wait(1400)
    await click(page.getByPlaceholder('Find an app').first(), { ms: 600 })
    await type('sig', 160)
    await wait(1500)
    await page.keyboard.press('Escape')
    await wait(300)
    await page.keyboard.press('Escape')
    await wait(500)
    await page.keyboard.press('Meta+k')
    await wait(700)
    await type('acme', 110)
    await wait(1500)
    await page.keyboard.press('Escape')
    await wait(600)
  },

  // Import a PowerPoint deck into Docs, then present it.
  async pptxImport({ page, signIn, startCapture, wait, moveTo, click }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1800)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(500)
    const chooser = page.waitForEvent('filechooser')
    await click(page.getByRole('button', { name: 'Import docs' }), { ms: 800, after: 200 })
    await (await chooser).setFiles(
      fileURLToPath(new URL('./demo-files/Pilot review.pptx', import.meta.url)),
    )
    await wait(2600)
    await click(page.getByRole('button', { name: 'Present' }).first(), { ms: 800, after: 1800 })
    await page.keyboard.press('ArrowRight')
    await wait(1600)
    await page.keyboard.press('ArrowRight')
    await wait(1600)
    await page.keyboard.press('Escape')
    await wait(900)
  },

  // Dictate on a Mac, drawn from the Mac app's own pill and edge glow (dictate-mac/index.html).
  async dictateMac({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./dictate-mac/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(600)
    await startCapture()
    await moveTo(1500, 860, 10)
    const run = (js) => page.evaluate(js)
    await wait(900)
    await run(() => window.showKey('hold <kbd>right ⌥</kbd>'))
    await wait(500)
    await run(() => window.listen())
    await wait(3600)
    await run(() => window.hideKey())
    await run(() => window.writeUp())
    await wait(1300)
    await run(() =>
      window.land(
        'Yes, the pilot starts January 12. Annual billing works, with an exit after the pilot.',
      ),
    )
    await wait(1600)
    await run(() => window.showKey('<kbd>space</kbd> sends it'))
    await wait(900)
    await run(() => window.send())
    await wait(800)
    await run(() => window.hideKey())
    await wait(1800)
  },

  // Dictate's settings in the web app, in the order the walkthrough names them: the offline model,
  // sounds, then bringing a word list over.
  async dictateSettings({ page, signIn, startCapture, wait, moveTo, point }) {
    await signIn()
    await page.goto(`${B}/dictate`)
    const models = page.getByRole('region', { name: 'Models' })
    await models.waitFor()
    await models.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(1200)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(300)
    await point(models.getByRole('radio', { name: /On this Mac only/ }), { ms: 700 })
    await wait(3600)
    const keys = page.getByRole('region', { name: 'Shortcut and sounds' })
    await keys.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    await wait(900)
    await point(keys.getByText('Chime', { exact: true }).first(), { ms: 700 })
    await wait(1200)
    const words = page.getByRole('region', { name: 'Words' })
    await words.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    await wait(900)
    await point(page.getByRole('button', { name: 'Import…' }).first(), { ms: 700 })
    await wait(2600)
  },

  // The Mac app, drawn from its own menu, notices and call offer (mac-app/index.html). Timed to
  // the voice (at() is seconds into the shot; the voice starts 0.35 s in).
  async macApp({ page, startCapture, wait, moveTo, point, click, at }) {
    await page.goto(new URL('./mac-app/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(700)
    await startCapture()
    const run = (js, a) => page.evaluate(js, a)
    await moveTo(800, 500, 10)
    await at(1.6)
    await point(page.getByTestId('dock-icon'), { ms: 700 })
    await at(3.2)
    await point(page.getByTestId('menubar-icon'), { ms: 700 })
    await at(5.5)
    await click(page.getByTestId('menubar-icon'), { ms: 200, before: 60, after: 0 })
    await run(() => window.menu(true))
    await moveTo(1180, 107, 500)
    await run(() => window.hover(1))
    await at(7.0)
    await run(() => {
      window.hover(0)
      window.menu(false)
      window.mention(true)
    })
    await moveTo(1000, 400, 600)
    await at(9.2)
    await click(page.getByTestId('mention'), { ms: 600, after: 200 })
    await at(10.9)
    await run(() => window.mention(false))
    await at(11.6)
    await run(() => window.offer(true))
    await at(12.6)
    await click(page.getByTestId('take-notes'), { ms: 600, after: 300 })
    await run(() => window.offer(false))
    await at(13.9)
    await run(() => window.update(true))
    await at(15.2)
    await click(page.getByTestId('restart'), { ms: 600, after: 200 })
    await run(() => window.update(false))
    await moveTo(358, 180, 500)
    await at(16.8)
    for (let i = 1; i <= 10; i++) {
      await run(
        ([w, h]) => window.select(358, 180, w, h),
        [Math.round((760 * i) / 10), Math.round((315 * i) / 10)],
      )
      await page.mouse.move(358 + (760 * i) / 10, 180 + (315 * i) / 10)
      await wait(35)
    }
    await run(() => window.editor())
    await wait(300)
    await run(() => window.arrow())
    await at(18.1)
    await click(page.getByTestId('share'), { ms: 500, after: 100 })
    await run(() => window.copied())
    await at(19.1)
  },

  // Phone shortcuts: holding the icon on a phone (phone/index.html), then the iPhone steps in
  // Settings → Apps.
  async phoneShortcuts({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(new URL('./phone/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(500)
    await startCapture()
    await moveTo(1000, 500, 10)
    await point(page.getByTestId('hs'), { ms: 600 })
    await page.mouse.down()
    await wait(400)
    await page.evaluate(() => window.hold())
    await wait(800)
    await page.mouse.up()
    await point(page.getByTestId('voice'), { ms: 600 })
    await wait(1200)
    await page.mouse.down()
    await wait(70)
    await page.mouse.up()
    await page.evaluate(() => window.pick())
    await wait(1400)
    await page.goto(`${B}/settings/apps`)
    const card = page.getByRole('region', { name: 'Phone shortcuts' })
    await card.waitFor()
    await card.scrollIntoViewIfNeeded()
    await click(card.getByRole('button', { name: 'Set up' }), { ms: 500, after: 400 })
    await click(card.getByRole('button', { name: 'iPhone' }), { ms: 600, after: 2400 })
  },

  // Save a signature from a photo of it on paper, cleaned up.
  async signPhoto({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/sign`)
    await page.getByRole('region', { name: 'Your signature' }).waitFor()
    await page
      .getByRole('region', { name: 'Your signature' })
      .getByRole('button', { name: 'Add' })
      .first()
      .click()
    await page.getByRole('tab', { name: 'Upload' }).click()
    await wait(1200)
    // Capture starts with the Upload tab open, so the photo lands on the word "Signers".
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(300)
    await page
      .locator('input[type=file]')
      .last()
      .setInputFiles(fileURLToPath(new URL('./demo-files/Signature photo.jpg', import.meta.url)))
    await wait(1700)
    const ink = page.getByRole('slider').first()
    if (await ink.count()) await point(ink, { ms: 500 })
    await wait(500)
    await click(page.getByRole('button', { name: 'Save this signature' }), { ms: 600, after: 1800 })
  },

  // Your other tools: the team chat linked on the rail, then AI tools connected to Hotsauce.
  // Timed to the voice.
  async toolsLink({ page, signIn, startCapture, moveTo, point, at }) {
    await signIn()
    await page.goto(`${B}/today`)
    await page.getByTestId('today-greeting').waitFor()
    await page.waitForTimeout(1500)
    await startCapture()
    await moveTo(700, 450, 10)
    await at(1.9)
    await point(page.getByTestId('app-link-chat').first(), { ms: 800 })
    await at(7.6)
    await page.goto(`${B}/settings/connections`)
    const ai = page.getByRole('region', { name: 'Connect an AI tool to Hotsauce' })
    await ai.waitFor()
    await at(8.6)
    await point(ai.getByRole('heading').first(), { ms: 700 })
    const signInCard = page.getByRole('region', { name: 'Connect by signing in' })
    await at(10.6)
    await signInCard.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    await at(11.8)
    await point(signInCard.getByText('Claude', { exact: true }).first(), { ms: 700 })
    await at(13.2)
    await point(signInCard.getByText('Team chat', { exact: true }).first(), { ms: 700 })
    await at(14.9)
  },

  // December's year in review: the banner on Today, the cards, Save as image, the team's year.
  async yearInReview({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/today`)
    await page.getByTestId('recap-banner').waitFor()
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(400)
    await click(page.getByTestId('recap-banner-open'), { ms: 900, after: 1800 })
    const scroller = page.getByTestId('year-in-review')
    for (const id of ['recap-meetings', 'recap-top-people', 'recap-busiest', 'recap-apps']) {
      const card = page.getByTestId(id)
      await card.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      await wait(1500)
      if (id === 'recap-top-people') {
        await point(page.getByTestId(`${id}-save`), { ms: 700 })
        await wait(900)
      }
    }
    await scroller.evaluate((el) => el.scrollTo({ top: 0, behavior: 'smooth' }))
    await wait(900)
    await click(page.getByTestId('recap-tab-team'), { ms: 800, after: 1800 })
    await page
      .getByTestId('recap-team-meetings')
      .evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    await wait(2200)
  },

  // Today: Needs you ticked off in place, the 3D sky with the real weather, then the tiles.
  // Timed to the walkthrough's voice.
  async today({ page, signIn, startCapture, moveTo, point, click, at }) {
    await signIn()
    await page.goto(`${B}/today`)
    await page.getByTestId('today-greeting').waitFor()
    await page.waitForTimeout(3500)
    await startCapture()
    await moveTo(700, 500, 10)
    await at(0.6)
    await point(page.getByTestId('today-greeting'), { ms: 700 })
    await at(2.0)
    await point(page.getByTestId('needs-you-count'), { ms: 700 })
    const items = page.getByTestId('needs-you-item')
    await at(5.5)
    await point(items.filter({ hasText: 'Mutual NDA' }), { ms: 600, fx: 0.2 })
    await at(7.0)
    await point(items.filter({ hasText: 'What are you working' }), { ms: 500, fx: 0.2 })
    await at(8.3)
    await point(items.filter({ hasText: 'Ship the pilot report' }), { ms: 600, fx: 0.2 })
    await at(9.6)
    await click(
      items.filter({ hasText: 'Water the office plants' }).getByTestId('needs-you-done'),
      {
        ms: 700,
      },
    )
    await at(11.0)
    await click(items.filter({ hasText: 'Call Sam' }).getByTestId('needs-you-later'), { ms: 600 })
    await click(page.getByText('Tomorrow at 9 AM').first(), { ms: 400 })
    await at(12.6)
    await point(page.getByTestId('needs-you-updates'), { ms: 700, fx: 0.15 })
    await at(15.3)
    await click(page.getByTestId('today-weather-on'), { ms: 700 })
    await at(17.6)
    await point(page.getByTestId('today-sky'), { ms: 900, fx: 0.72, fy: 0.35 })
    await at(24.6)
    await click(page.getByTestId('today-weather'), { ms: 700 })
    await at(26.9)
    await page.keyboard.press('Escape')
    await click(page.getByTestId('today-edit'), { ms: 700 })
    await at(30.4)
  },

  async docs({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1500)
    await startCapture()
    await moveTo(500, 400, 10)
    await wait(600)
    await click(page.getByRole('treeitem', { name: /^plans/ }))
    await click(page.getByRole('treeitem', { name: /^q4-plan/ }), { after: 1400 })
    // Add a line to the risks list, with a link to the hiring plan.
    const last = page.locator('.cm-line', { hasText: 'We underestimate onboarding' })
    await click(last, { fx: 0.98 })
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await type('We hire too late: see [[hir')
    await wait(900)
    await page.keyboard.press('Enter')
    await wait(1500)
    await click(page.getByTestId('history-toggle'), { after: 2200 })
    const versions = page.getByRole('complementary').last().getByRole('listitem')
    if ((await versions.count()) > 2) await click(versions.nth(2), { after: 2200 })
    await click(page.getByTestId('history-toggle'), { after: 800 })
    await click(page.getByRole('button', { name: 'Reading view' }), { after: 2600 })
  },

  // Meetings, filmed against the demo build (`vite --mode demo`), which files two earlier Acme
  // calls: prep for the next call, a finished note with its transcript, then filing it.
  async meetings({ page, signIn, startCapture, wait, moveTo, click, point }) {
    await signIn()
    await page.goto(`${B}/meetings`)
    await wait(1800)
    await startCapture()
    await moveTo(900, 300, 10)
    await wait(700)
    await click(page.getByRole('button', { name: 'Acme sync' }), { after: 1600 })
    await point(page.getByRole('region', { name: 'Last meetings' }).getByRole('listitem').first(), {
      ms: 800,
    })
    await wait(1300)
    await point(
      page.getByRole('region', { name: 'Open with them' }).getByRole('listitem').first(),
      {
        ms: 700,
      },
    )
    await wait(1300)
    await point(page.getByRole('button', { name: 'Ask for a fuller brief' }), { ms: 700 })
    await wait(1100)
    const recent = page.getByRole('region', { name: 'Recent meetings' }).first()
    await click(recent.getByRole('link', { name: /Acme kickoff/ }), { after: 2000 })
    await point(page.getByText('Needs and objections', { exact: true }).first(), { ms: 800 })
    await wait(1200)
    await point(page.getByText(/On pricing, annual works/), { ms: 800 })
    await wait(1400)
    const add = page.getByText('Add to Acme').first()
    await point(add, { ms: 800 })
    await wait(700)
    await click(add.locator('xpath=..').getByRole('button').first(), { after: 1500 })
    await click(page.getByRole('link', { name: /^Acme \d/ }), { after: 2600 })
  },

  // The same story as the meetings loop, timed to the walkthrough's voice.
  async meetingsTour({ page, signIn, startCapture, moveTo, click, point, at }) {
    await signIn()
    await page.goto(`${B}/meetings`)
    await page.waitForTimeout(1800)
    await startCapture()
    await moveTo(900, 300, 10)
    await at(3.0)
    await click(page.getByRole('button', { name: 'Acme sync' }), { ms: 600 })
    await at(6.9)
    await point(page.getByRole('region', { name: 'Last meetings' }).getByRole('listitem').first(), {
      ms: 700,
    })
    await at(9.3)
    await point(
      page.getByRole('region', { name: 'Open with them' }).getByRole('listitem').first(),
      { ms: 700 },
    )
    await at(13.9)
    await point(page.getByRole('button', { name: 'Ask for a fuller brief' }), { ms: 700 })
    await at(15.6)
    const recent = page.getByRole('region', { name: 'Recent meetings' }).first()
    await click(recent.getByRole('link', { name: /Acme kickoff/ }), { ms: 700 })
    await at(17.6)
    await point(page.getByText(/On pricing, annual works/), { ms: 700 })
    await at(21.6)
    await point(page.getByText('Needs and objections', { exact: true }).first(), { ms: 700 })
    await at(26.8)
    await point(page.getByRole('link', { name: /^Acme \d/ }), { ms: 800 })
    await at(31.2)
    const add = page.getByText('Add to Acme').first()
    await point(add, { ms: 800 })
    await at(34.6)
    await click(add.locator('xpath=..').getByRole('button').first(), { ms: 400 })
    await at(35.8)
    await click(page.getByRole('link', { name: /^Acme \d/ }), { ms: 600 })
    await at(37.6)
    const bar = page.getByRole('textbox').first()
    if (await bar.count()) await point(bar, { ms: 600 })
    await at(40.0)
  },

  // Ask: a recipe from the / menu, then a question across meetings with its sources.
  async ask({ page, signIn, startCapture, wait, moveTo, click, type, point }) {
    await signIn()
    await page.goto(`${B}/meetings/ask`)
    await wait(1800)
    await startCapture()
    await moveTo(800, 600, 10)
    await click(page.getByPlaceholder('Ask across your meetings'))
    await type('What did Acme ask for on pricing?', 45)
    await page.keyboard.press('Enter')
    await wait(4200)
    await page.goto(`${B}/meetings`)
    await wait(1500)
    await click(page.getByPlaceholder(/type \/ for a recipe/))
    await type('/', 60)
    await wait(1200)
    await point(page.getByText('/What did we decide about…'), { ms: 700 })
    await wait(900)
    await point(page.getByText('/Draft a follow-up email'), { ms: 500 })
    await wait(1000)
    await page.keyboard.press('Escape')
    await wait(500)
  },

  // The built-in assistant (⌘J), opened over a doc, answering with links to what it used.
  async assistant({ page, signIn, startCapture, wait, moveTo, click, type, point }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1200)
    await page.getByRole('treeitem', { name: /^plans/ }).click()
    await page.getByRole('treeitem', { name: /^q4-plan/ }).click()
    await wait(1500)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(900)
    await click(page.getByRole('button', { name: 'Ask the assistant' }), { after: 1200 })
    const panel = page.getByRole('complementary').last()
    await point(panel.getByText('Recipes', { exact: true }), { ms: 700 })
    await wait(900)
    const box = page.getByRole('textbox', { name: /^Message Ask/ })
    await click(box)
    await type('/', 60)
    await wait(1300)
    await point(page.getByText('/What did we decide about…').last(), { ms: 700 })
    await wait(1100)
    await page.keyboard.press('Backspace')
    await wait(500)
    await type('When is standup, and when are demos?', 45)
    await page.keyboard.press('Enter')
    await wait(3500)
    const answer = page
      .getByRole('complementary')
      .last()
      .getByRole('link', { name: 'Team rituals' })
    await click(answer, { after: 2600 })
  },

  // Check-ins: answer this week's question, then reply to a teammate.
  async checkins({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/checkins`)
    await wait(1500)
    await startCapture()
    await moveTo(800, 400, 10)
    await wait(700)
    await click(page.getByRole('link', { name: /What will you get done this week/ }), {
      after: 1400,
    })
    await click(page.getByTestId('checkin-answer'))
    await type('Ship the Q1 roadmap draft and book the field visits.', 40)
    await wait(500)
    await click(page.getByTestId('checkin-submit'), { after: 1500 })
    await click(page.getByTestId('checkin-reply-open').first(), { after: 600 })
    await type('Nice. Shout if the quote isn’t in by Wednesday.', 40)
    await click(page.getByTestId('checkin-reply-send').first(), { after: 2200 })
  },

  async tasks({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/tasks/today`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 500, 10)
    await wait(600)
    const item = page.getByTestId('meeting-item').filter({ hasText: 'send pricing one-pager' })
    await click(item.getByTestId('meeting-item-add'), { after: 1200 })
    await moveTo(1000, 200, 500)
    await page.keyboard.press('q')
    await wait(400)
    await type('Book the Boston pilot visit next tuesday p2 #Launch', 40)
    await wait(1200)
    await page.keyboard.press('Enter')
    await wait(500)
    await page.keyboard.press('Escape')
    await wait(800)
    await click(page.getByTestId('quick-add-open'), { after: 500 })
    await click(page.getByTestId('ramble-open'), { after: 3600 })
    await click(page.getByTestId('ramble-stop'))
    await page.getByTestId('ramble-review').waitFor({ timeout: 15000 })
    await wait(2200)
    await click(page.getByTestId('ramble-add'), { after: 1800 })
  },

  async notes({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/notes`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await click(
      page.getByTestId('notes-new-list').or(page.getByTestId('notes-take-note')).first(),
      { after: 500 },
    )
    if (await page.getByTestId('checklist-new').isVisible()) {
      await type('Pilot kit: labels', 40)
      await page.keyboard.press('Enter')
      await type('Spare swabs', 40)
      await page.keyboard.press('Enter')
    } else {
      await page.getByTestId('composer-title').click()
      await type('Pilot kit', 40)
    }
    await wait(500)
    await click(page.getByTestId('composer-close'), { after: 1000 })
    const card = page.getByTestId('note-card').filter({ hasText: 'Board meeting ideas' })
    await click(card.getByTestId('note-card-open').or(card).first(), { after: 900 })
    const editor = page.getByTestId('note-editor')
    await click(editor.getByTestId('note-color'), { after: 500 })
    await click(
      editor.getByTestId('note-color-teal').or(page.getByTestId('note-color-teal')).first(),
      { after: 500 },
    )
    await click(editor.getByTestId('note-editor-pin'), { after: 500 })
    await click(editor.getByTestId('note-editor-x'), { after: 2200 })
  },

  async clipsRecorder({ page, signIn, startCapture, wait, moveTo, point }) {
    await signIn()
    await page.goto(`${B}/clips/new`)
    await wait(1500)
    await page.getByText('Screen only').first().click()
    await wait(1200)
    await page.evaluate(() => {
      for (const o of document.querySelectorAll('option'))
        if (/fake/i.test(o.textContent)) o.textContent = 'Built-in microphone'
    })
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(700)
    await point(page.getByText('Screen only').first(), { ms: 800 })
    await wait(900)
    await point(page.getByRole('button', { name: 'Start recording' }), { ms: 800 })
    await wait(1500)
  },

  // The Clips player, with a clip from DEMO_CLIP (a dir holding composite.mp4 and thumb.jpg: footage with
  // the camera bubble in it, made with the server's own composite()). The clip's API answers are
  // routed here so the shot needs no real recording, transcriber or language model.
  async clipsPlayer({ page, signIn, startCapture, wait, moveTo, click, point, type }) {
    const dir = process.env.DEMO_CLIP
    if (!dir) throw new Error('set DEMO_CLIP to a dir with composite.mp4 and thumb.jpg')
    // Recorded a little before the page clock (TOUR_CLOCK), so it reads as this morning.
    const now = new Date(
      (process.env.TOUR_CLOCK ? Date.parse(process.env.TOUR_CLOCK) : Date.now()) - 50 * 60_000,
    ).toISOString()
    let clip = {
      id: 'demo-q4',
      title: 'Q4 plan, before Friday’s board meeting',
      summary: null,
      mode: 'screen_camera',
      status: 'ready',
      error: null,
      durationMs: 21000,
      sizeBytes: 4_000_000,
      width: 1920,
      height: 1080,
      mimeType: 'video/mp4',
      owner: { name: 'Ada Lovelace', email: 'ada@example.test' },
      isOwner: true,
      createdAt: now,
      updatedAt: now,
      transcriptStatus: 'ready',
      transcriptError: null,
      compositeStatus: 'ready',
      screenSurface: 'browser',
      screenLabel: 'Q4 plan',
      speakers: [{ id: 0, name: 'Speaker 1', named: false }],
      aiSummary: null,
      aiActions: null,
      videoUrl: '/demo-clip/composite.mp4',
      thumbUrl: '/demo-clip/thumb.jpg',
      downloadUrl: '/demo-clip/composite.mp4',
    }
    const transcript = [
      {
        start: 0,
        end: 4,
        speaker: 0,
        text: 'Quick one before Friday: here’s the Q4 plan the board will see.',
      },
      {
        start: 4,
        end: 9,
        speaker: 0,
        text: 'I added a risk under Risks, that we hire too late, and linked it to the hiring plan.',
      },
      {
        start: 9,
        end: 14,
        speaker: 0,
        text: 'History shows Priya’s edit from Monday, when she added the second assay scientist.',
      },
      {
        start: 14,
        end: 21,
        speaker: 0,
        text: 'Can you read it before Friday and leave comments right in the doc? Thanks.',
      },
    ]
    const ctx = page.context()
    const json = (route, body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await ctx.route('**/demo-clip/*', (route) =>
      route.fulfill({ path: `${dir}/${new URL(route.request().url()).pathname.split('/').pop()}` }),
    )
    await ctx.route('**/api/clips**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.pathname === '/api/clips/config') return json(route, { available: true })
      if (url.pathname === '/api/clips') return json(route, { clips: [clip] })
      if (url.pathname === '/api/clips/demo-q4' && req.method() === 'PATCH') {
        const name = Object.values(req.postDataJSON().speakers ?? {})[0]
        if (name) clip = { ...clip, speakers: [{ id: 0, name, named: true }] }
        return json(route, clip)
      }
      if (url.pathname === '/api/clips/demo-q4/ai') {
        await new Promise((r) => setTimeout(r, 1200))
        const { kind } = req.postDataJSON()
        clip =
          kind === 'summary'
            ? {
                ...clip,
                aiSummary:
                  'Ada walks through the Q4 plan before Friday’s board meeting: a new hiring risk, linked to the hiring plan, and Priya’s latest edit. She asks for comments in the doc before Friday.',
              }
            : {
                ...clip,
                aiActions:
                  '- [ ] Read the Q4 plan before Friday\n- [ ] Leave comments in the doc\n- [ ] Check the hiring plan risk',
              }
        return json(route, clip)
      }
      if (url.pathname === '/api/clips/demo-q4') return json(route, { clip, transcript })
      return route.fallback()
    })
    await signIn()
    await page.goto(`${B}/clips`)
    await wait(2500)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(600)
    await click(page.getByRole('link', { name: /Q4 plan, before/ }).first(), { after: 1200 })
    const v = page.getByTestId('clip-video')
    await v.evaluate((el) => {
      el.muted = true
      el.play()
    })
    await wait(2500)
    await point(page.getByTestId('clip-speakers'), { ms: 700 })
    await click(page.getByTestId('clip-speakers').getByRole('button').first(), { after: 400 })
    await page.keyboard.press('ControlOrMeta+a')
    await type('Ada', 70)
    await page.keyboard.press('Enter')
    await wait(1400)
    await click(page.getByTestId('clip-summarize'), { after: 2600 })
    await click(page.getByTestId('clip-actions'), { after: 1400 })
    await page.mouse.wheel(0, 300)
    await wait(1600)
    await click(page.getByRole('button', { name: '1.5×' }).or(page.getByText('1.5×')).first(), {
      after: 2000,
    })
  },

  async dictate({ page, signIn, startCapture, wait, moveTo, point }) {
    await signIn()
    await page.goto(`${B}/dictate`)
    await wait(1800)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(800)
    await point(page.getByRole('button', { name: 'Connect this Mac' }).first(), { ms: 900 })
    await wait(1800)
    await point(page.getByText('Record a voice note here').first(), { ms: 900 })
    await wait(1200)
    await page.getByText('Record a voice note here').first().click()
    await wait(2500)
  },

  // The Mac app's step-by-step setup, from the app's own drawings (mac-setup/index.html).
  async macSetup({ page, startCapture, wait, moveTo, click }) {
    await page.goto(new URL('./mac-setup/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(600)
    await startCapture()
    const show = (s) => page.evaluate((n) => window.show(n), s)
    const hot = (id) => page.getByTestId(id)
    await moveTo(900, 600, 10)
    await wait(500)
    await click(hot('field'), { ms: 700 })
    await wait(500)
    await click(hot('continueField'), { ms: 600 })
    await show(1)
    await wait(1300)
    await click(hot('next'), { ms: 800 })
    await show(2)
    await wait(1200)
    await click(hot('google'), { ms: 800 })
    await wait(500)
    await show(3)
    await wait(2600)
    await click(hot('next'), { ms: 800 })
    await show(4)
    await wait(2600)
    await click(hot('skip'), { ms: 700 })
    await show(5)
    await wait(1200)
    await click(hot('open'), { ms: 700, after: 1200 })
  },

  // Send feedback from any page, with a picture of that page attached.
  async feedback({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/tasks`)
    await wait(2000)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(700)
    await click(page.getByTestId('account-menu'), { ms: 900, after: 700 })
    await click(page.getByTestId('menu-help-group'), { ms: 600, after: 700 })
    await click(page.getByRole('menuitem', { name: 'Send feedback' }), { ms: 600, after: 1400 })
    await click(page.getByText('I have an idea'), { ms: 700 })
    await click(page.getByRole('textbox').first(), { ms: 500 })
    await type('Let me drag a task onto a day in the week view to reschedule it.', 38)
    await wait(500)
    await click(page.getByRole('button', { name: 'Add a picture of the page you were on' }), {
      ms: 700,
      after: 1300,
    })
    await click(page.getByRole('button', { name: 'Send' }), { ms: 700, after: 2200 })
    await moveTo(760, 700, 700)
    await wait(1800)
  },

  // The tour's short cut of feedback: the menu is already open, so the form and the
  // page picture show within the last line of the "Make it yours" chapter.
  async feedbackQuick({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/tasks`)
    await wait(2000)
    await page.getByTestId('account-menu').click()
    await page.getByTestId('menu-help-group').click()
    await wait(600)
    await startCapture()
    await moveTo(900, 450, 10)
    await click(page.getByRole('menuitem', { name: 'Send feedback' }), { ms: 500, after: 700 })
    await click(page.getByText('I have an idea'), { ms: 500 })
    await click(page.getByRole('button', { name: 'Add a picture of the page you were on' }), {
      ms: 500,
      after: 600,
    })
    await click(page.getByRole('textbox').first(), { ms: 400 })
    await type('Drag a task onto a day to reschedule it.', 22)
    await wait(1200)
  },

  async boards({ page, signIn, startCapture, wait, moveTo }) {
    await signIn()
    await page.goto(`${B}/boards`)
    await wait(1500)
    await page.getByRole('button', { name: 'New board' }).first().click()
    await wait(2500)
    await startCapture()
    await moveTo(900, 450, 10)
    const drag = async (x1, y1, x2, y2) => {
      await moveTo(x1, y1, 400)
      await page.mouse.down()
      await moveTo(x2, y2, 600)
      await page.mouse.up()
      await wait(200)
    }
    await page.mouse.click(1000, 650)
    await wait(300)
    await page.keyboard.press('r')
    await wait(200)
    await drag(650, 280, 900, 430)
    await page.keyboard.press('Escape')
    await page.keyboard.press('o')
    await drag(1150, 280, 1400, 430)
    await page.keyboard.press('Escape')
    await page.keyboard.press('a')
    await drag(910, 355, 1140, 355)
    await page.keyboard.press('Escape')
    await page.keyboard.press('t')
    await moveTo(700, 340, 400)
    await page.mouse.click(700, 340)
    await page.keyboard.type('Kit ships', { delay: 50 })
    await page.keyboard.press('Escape')
    await wait(1200)
  },

  async people({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/people`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(600)
    await point(page.getByText('Priya Natarajan').first(), { ms: 700 })
    await wait(400)
    await click(page.getByText('Dana Lee').first(), { after: 1400 })
    await click(page.getByRole('button', { name: /Add a note/ }), { after: 500 })
    await type('Head of ops at Acme. Likes a short agenda the day before.', 38)
    await wait(300)
    await click(page.getByRole('button', { name: 'Save' }), { after: 1400 })
    await point(page.getByText('Acme sync').first(), { ms: 700 })
    await wait(900)
    await click(page.getByRole('link', { name: 'acme.com', exact: true }).last(), { after: 2200 })
  },

  async forms({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/forms`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await click(page.getByTestId('new-form'), { after: 600 })
    const inTeam = page.getByTestId('new-form-in-team')
    if (await inTeam.isVisible().catch(() => false)) await click(inTeam, { after: 1500 })
    // The new form opens with its name selected, ready to type over.
    await page.getByTestId('form-title').waitFor()
    await wait(600)
    await type('Site visit sign-up', 40)
    await wait(600)
    await click(page.getByRole('button', { name: 'Add question' }), { after: 1500 })
  },

  async sign({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/files?space=team&folder=Pilot%20launch`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    const row = page.getByTestId('files-row').filter({ hasText: 'Acme pilot one-pager.pdf' })
    await click(row.getByTestId('files-open'), { after: 1200 })
    await click(page.getByTestId('file-send-for-signature'), { after: 1500 })
    await page.getByTestId('sign-page-1').locator('canvas').waitFor()
    await wait(900)
    // Ada signs first, then someone outside the team, who gets an emailed link.
    await click(page.getByTestId('sign-person-add'), { after: 400 })
    await click(page.getByTestId('sign-person-name').nth(1))
    await type('Maya Lin', 30)
    await click(page.getByTestId('sign-person-email').nth(1))
    await type('maya@northwind.example', 20)
    await wait(500)
    const layer = page.locator('[data-page-layer="1"]')
    await click(page.getByTestId('sign-add-signature'), { after: 500 })
    await click(layer, { fx: 0.3, fy: 0.62, after: 700 })
    await page.getByTestId('sign-fields-for').selectOption('s2')
    await wait(500)
    await click(page.getByTestId('sign-add-signature'), { after: 500 })
    await click(layer, { fx: 0.7, fy: 0.62, after: 900 })
    await click(page.getByTestId('sign-send'), { after: 1400 })
    await click(page.getByTestId('sign-send-confirm'), { after: 1800 })
    await click(page.getByTestId('sign-link-copy'), { after: 1000 })
    await click(page.getByRole('button', { name: 'Done' }), { after: 1200 })
    await page.getByTestId('sign-progress').scrollIntoViewIfNeeded()
    await wait(2200)
  },

  async booking({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/meetings/booking`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await click(page.getByRole('button', { name: 'New booking link' }), { after: 700 })
    await click(page.getByTestId('booking-title'))
    await type('Intro call', 45)
    await wait(1500)
  },

  async briefcast({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/briefcast`)
    await wait(1500)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(600)
    await click(page.getByRole('button', { name: /Make today/ }), { after: 2200 })
    const play = page.getByRole('button', { name: /^Play/ }).first()
    if (await play.count()) await click(play, { after: 900 })
    await point(page.getByText(/three meetings today/).first(), { ms: 900 })
    await page.mouse.wheel(0, 260)
    await wait(1800)
    await page.mouse.wheel(0, 300)
    await wait(1600)
    await point(page.getByRole('button', { name: 'Get my private feed link' }), { ms: 700 })
    await click(page.getByRole('button', { name: 'Get my private feed link' }), { after: 2000 })
  },

  async files({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    const DIR = process.env.DEMO_FILES
    await signIn()
    await page.goto(`${B}/files`)
    await wait(2000)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(500)
    await click(page.getByRole('button', { name: 'New folder' }), { after: 400 })
    await type('Launch', 70)
    await click(page.getByRole('button', { name: 'Create' }), { after: 1000 })
    await click(page.getByRole('button', { name: /^Launch/ }).first(), { after: 1000 })
    const chooser = page.waitForEvent('filechooser')
    await point(page.getByRole('button', { name: 'Upload' }).last(), { ms: 600 })
    await page.getByRole('button', { name: 'Upload' }).last().click()
    await (await chooser).setFiles([
      `${DIR}/Pilot budget.pdf`,
      `${DIR}/Quarterly plan.docx`,
      `${DIR}/Sign-ups chart.png`,
    ])
    await wait(2500)
    await click(page.getByRole('button', { name: /^Sign-ups chart/ }).first(), { after: 2600 })
    await page.keyboard.press('Escape')
    await wait(700)
    await click(page.getByRole('searchbox', { name: 'Search files' }), { after: 200 })
    // The live demo's mock searches uploaded files by name (it has no PDF text).
    await type('budget', 80)
    await wait(2200)
  },

  // Links: reading progress in the list, a highlight with a note, then a paper's details.
  async forYou({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/today`)
    await wait(1800)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    // The rail counts what's new; For you lists every @mention, newest first.
    await click(page.getByRole('link', { name: /^For you/ }), { after: 1400 })
    await point(page.getByText('Priya Natarajan mentioned you').first(), { ms: 700 })
    await wait(900)
    await click(page.getByRole('button', { name: 'Later: Ship the pilot report' }), { after: 1200 })
    await click(page.getByRole('link', { name: /^Q4 plan/ }), { after: 1000 })
    await page.locator('.cm-line').first().waitFor()
    await wait(2200)
  },

  async tables({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    const DIR = process.env.DEMO_FILES
    await signIn()
    await page.goto(`${B}/tables`)
    await wait(1500)
    // Import the sample before filming; the shot starts on the table.
    await page.getByTestId('import-table-button').click()
    const inTeam = page.getByTestId('import-table-button-in-team')
    const chooser = page.waitForEvent('filechooser')
    if (await inTeam.isVisible().catch(() => false)) await inTeam.click()
    await (await chooser).setFiles([`${DIR}/Field visits.csv`])
    await page.getByTestId('table-grid').waitFor()
    await wait(1500)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    const cell = (a) => page.locator(`[data-cell="${a}"]`)
    await click(cell('A6'), { after: 300 })
    await type('Total', 70)
    await page.keyboard.press('Tab')
    await type('=SUM(B2:B5)', 70)
    await page.keyboard.press('Tab')
    await type('=SUM(C2:C5)', 70)
    await page.keyboard.press('Enter')
    await wait(900)
    await click(cell('C6'), { after: 300 })
    await point(page.getByTestId('formula-bar'), { ms: 700 })
    await wait(1200)
    await point(cell('C6'), { ms: 700 })
    await wait(1800)
  },

  async links({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/links`)
    await wait(1500)
    await startCapture()
    await moveTo(800, 500, 10)
    await wait(700)
    const review = page.getByTestId('links-list').getByText('How to run a weekly review')
    await point(review, { ms: 700 })
    await wait(900)
    await click(review, { after: 1600 })
    await click(page.getByTestId('link-start-over'), { after: 1200 })
    // Highlight a sentence by dragging across it, then add a note.
    const line = page.getByTestId('link-body').getByText(/Dropping is allowed/)
    const box = await line.boundingBox()
    if (box) {
      const text = await line.evaluate((el) => {
        const range = document.createRange()
        const node = [...el.childNodes].find((n) => n.textContent?.includes('Dropping is allowed'))
        const at = node?.textContent?.indexOf('Dropping is allowed') ?? -1
        if (!node || at < 0) return null
        range.setStart(node, at)
        range.setEnd(node, at + 'Dropping is allowed.'.length)
        const r = range.getBoundingClientRect()
        return { x0: r.left + 2, x1: r.right - 1, y: r.top + r.height / 2 }
      })
      if (text) {
        await moveTo(text.x0, text.y, 600)
        await page.mouse.down()
        await moveTo(text.x1, text.y, 700)
        await page.mouse.up()
        await wait(700)
        await click(page.getByTestId('link-add-note'), { after: 600 })
        await type('Let’s drop two old projects this week.', 45)
        await click(page.getByTestId('link-note-save'), { after: 1400 })
      }
    }
    await click(page.getByRole('link', { name: 'Links' }).first(), { after: 1400 })
    await click(page.getByTestId('links-view-highlights'), { after: 1800 })
    await click(page.getByTestId('links-view-unread'), { after: 1000 })
    await click(page.getByTestId('links-list').getByText('Meeting notes that write themselves'), {
      after: 1400,
    })
    await click(page.getByTestId('link-start-over'), { after: 900 })
    await point(page.getByTestId('link-paper'), { ms: 700 })
    await wait(900)
    await point(page.getByTestId('link-abstract'), { ms: 700 })
    await wait(1800)
  },

  // The rail: names on, pin an app from the grid, then ⌘K to jump to a doc.
  async rail({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/today`)
    await wait(1800)
    await startCapture()
    await moveTo(700, 450, 10)
    await wait(500)
    await click(page.getByTestId('rail-toggle'), { after: 1200 })
    await point(page.getByTestId('app-switch-docs'), { ms: 600 })
    await wait(600)
    await click(page.getByTestId('rail-toggle'), { after: 700 })
    await click(page.getByTestId('launcher-button'), { after: 1100 })
    await point(page.getByTestId('launcher'), { ms: 700, fx: 0.5, fy: 0.4 })
    await wait(900)
    await page.keyboard.press('Escape')
    await wait(400)
    await page.keyboard.press('Meta+k')
    await wait(700)
    await type('q4 plan', 90)
    await wait(1100)
    await page.keyboard.press('Enter')
    await wait(2200)
  },

  // Slides: the kickoff deck, Present, step through, laser, then presenter view.
  async slides({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1400)
    await page.getByRole('treeitem', { name: /^plans/ }).click()
    await page.getByRole('treeitem', { name: /^q4-kickoff-slides/ }).click()
    await page.getByTestId('editor-content').waitFor()
    await wait(1200)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(600)
    await point(page.locator('.cm-line', { hasText: 'Notes: Thank' }), { ms: 700 })
    await wait(1000)
    await click(page.getByTestId('present'), { after: 1800 })
    await page.keyboard.press('ArrowRight')
    await wait(1600)
    await page.keyboard.press('ArrowRight')
    await wait(1200)
    await page.keyboard.press('l')
    await moveTo(700, 420, 500)
    await moveTo(950, 520, 900)
    await moveTo(780, 600, 700)
    await wait(600)
    await page.keyboard.press('Escape')
    await wait(900)
    await page.keyboard.press('Meta+k')
    await wait(500)
    await page.getByTestId('cmdk-input').fill('presenter view')
    await wait(800)
    await page.getByTestId('cmdk-command-doc-presenter-view').click()
    await wait(2000)
    await page.keyboard.press('ArrowRight')
    await wait(2200)
  },

  // Comments: a comment with an @mention under a doc.
  async comments({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1400)
    await page.getByRole('treeitem', { name: /^plans/ }).click()
    await page.getByRole('treeitem', { name: /^q4-plan/ }).click()
    await page.getByTestId('editor-content').waitFor()
    await wait(1200)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    await click(page.getByTestId('comments-toggle'), { after: 1200 })
    await click(page.getByTestId('comment-input'), { after: 300 })
    await type('Looks good. @Pri', 70)
    await wait(900)
    await page.keyboard.press('Enter')
    await wait(300)
    await type('can you check the hiring dates?', 45)
    await wait(500)
    await click(page.getByTestId('comment-send'), { after: 2200 })
  },

  // Word and PDF downloads from the Share menu.
  async download({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(1400)
    await page.getByRole('treeitem', { name: /^plans/ }).click()
    await page.getByRole('treeitem', { name: /^q4-plan/ }).click()
    await page.getByTestId('editor-content').waitFor()
    await wait(1000)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    await click(page.getByTestId('share-menu'), { after: 1100 })
    await point(page.getByTestId('download-docx'), { ms: 600 })
    await wait(700)
    await point(page.getByTestId('download-pdf'), { ms: 500 })
    await wait(1300)
  },

  // PDF tools: open a 3-page report, move a page, then find and black out a name.
  async pdfTools({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    const DIR = process.env.DEMO_FILES
    await signIn()
    await page.goto(`${B}/files`)
    await wait(1500)
    await page
      .getByTestId('files-input')
      .first()
      .setInputFiles([`${DIR}/Pilot report.pdf`])
    const row = page.getByTestId('files-row').filter({ hasText: 'Pilot report.pdf' }).first()
    await row.waitFor({ timeout: 15000 })
    await wait(1200)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    await click(row.getByTestId('files-row-menu'), { after: 800 })
    await click(page.getByTestId('files-pdf-tools'), { after: 1500 })
    await click(page.getByTestId('pdf-page').nth(0).getByTestId('pdf-page-later'), { after: 900 })
    await click(page.getByTestId('pdf-page').nth(2).getByTestId('pdf-page-rotate'), { after: 900 })
    await click(page.getByTestId('pdf-tab-redact'), { after: 1100 })
    await click(page.getByTestId('pdf-redact-find'), { after: 300 })
    await type('Sam Okafor', 80)
    await click(page.getByTestId('pdf-redact-find-go'), { after: 1500 })
    await point(page.getByTestId('pdf-redact-box').first(), { ms: 700 })
    await wait(900)
    await click(page.getByTestId('pdf-redact-save'), { after: 2600 })
    await point(page.getByTestId('pdf-tools-saved'), { ms: 600 })
    await wait(1500)
  },

  // Themes: describe a look, the app previews it, Keep.
  async themes({ page, signIn, startCapture, wait, moveTo, click, type }) {
    await signIn()
    await page.goto(`${B}/settings/appearance`)
    await wait(1600)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    await click(page.getByTestId('theme-prompt'), { after: 300 })
    await type('a warm forest cabin', 75)
    await click(page.getByTestId('theme-make'), { after: 3200 })
    await click(page.getByTestId('theme-keep'), { after: 1500 })
    await click(page.getByTestId('app-switch-docs'), { after: 2200 })
  },

  // Music and screen breaks, from the account menu.
  async breaks({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/today`)
    await wait(1600)
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(500)
    await click(page.getByTestId('account-menu'), { after: 900 })
    await point(page.getByTestId('menu-music'), { ms: 600 })
    await click(page.getByTestId('menu-music-more'), { after: 1200 })
    await wait(1000)
    await page.keyboard.press('Escape')
    await wait(500)
    await page.goto(`${B}/settings`)
    await wait(1200)
    const on = page.getByTestId('breaks-on')
    await on.scrollIntoViewIfNeeded()
    await click(on, { after: 900 })
    await click(page.getByTestId('breaks-now'), { after: 6500 })
  },

  // The opening: a quick look across a few apps from the rail.
  async overview({ page, signIn, startCapture, wait, moveTo, click }) {
    await signIn()
    await page.goto(`${B}/today`)
    await wait(1800)
    await startCapture()
    await moveTo(900, 450, 10)
    await wait(1500)
    for (const app of ['docs', 'meetings', 'tasks']) {
      await click(page.getByTestId(`app-switch-${app}`), { after: 1900 })
    }
    await click(page.getByTestId('app-switch-today'), { after: 1500 })
  },

  // The Chrome extension's setup page, then its popup.
  async extension({ page, startCapture, wait, moveTo, point, click }) {
    const ctx = page.context()
    let [sw] = ctx.serviceWorkers()
    if (!sw) sw = await ctx.waitForEvent('serviceworker')
    const id = new URL(sw.url()).host
    await wait(1500)
    const setup = ctx.pages().find((p) => p.url().includes('/setup.html'))
    if (setup && setup !== page) await setup.close()
    await page.goto(`chrome-extension://${id}/setup.html`)
    await wait(1500)
    // The demo server runs on localhost; show the address a team would have, on every render.
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replace(/localhost:5191/g, 'hotsauce.fieldwork.example')
            .replace('Alt+Shift+H', '⌥⇧H')
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await startCapture()
    await moveTo(800, 450, 10)
    await wait(800)
    await point(page.locator('#step-connect'), { ms: 700 })
    await wait(1200)
    await point(page.locator('#step-pin'), { ms: 700 })
    await wait(1200)
    await point(page.locator('#step-try'), { ms: 700 })
    await wait(1000)
    await point(page.locator('#how'), { ms: 800 })
    await wait(1600)
    await point(page.locator('#settings'), { ms: 800 })
    await wait(1600)
  },

  // --- Send walkthrough shots ---

  // Sanitize any real firm name in the demo seed so only fictional companies appear on film.
  async sendHome({ page, signIn, startCapture, wait, moveTo, point, click }) {
    const sanitize = () =>
      page.evaluate(() => {
        const fix = () => {
          const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
          while (w.nextNode()) {
            const t = w.currentNode.textContent
            const u = t
              .replaceAll('Sequoia Capital', 'Northstar Ventures')
              .replaceAll('sequoia.example', 'northstar.example')
            if (u !== t) w.currentNode.textContent = u
          }
        }
        fix()
        new MutationObserver(fix).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        })
      })
    await signIn()
    await page.goto(`${B}/today`)
    await page.getByTestId('launcher-button').waitFor()
    await sanitize()
    await wait(1000)
    await startCapture()
    await moveTo(700, 450, 10)
    await wait(400)
    await click(page.getByTestId('launcher-button'), { after: 900 })
    const sendTile = page.getByTestId('launcher').getByText('Send', { exact: true }).first()
    await click(sendTile, { ms: 700, after: 1200 })
    await page.getByText('Series A Pitch Deck').first().waitFor()
    await point(page.getByText('Series A Pitch Deck').first(), { ms: 700 })
    await wait(1100)
    await click(page.getByText('Series A Pitch Deck').first(), { after: 400 })
    await page.getByTestId('send-metrics').waitFor()
    await wait(1600)
  },

  async sendFromFiles({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/files`)
    await wait(1000)
    await page
      .getByTestId('files-input')
      .first()
      .setInputFiles([
        fileURLToPath(new URL('./demo-files/Fieldwork Series A.pdf', import.meta.url)),
      ])
    const pdfRow = page
      .getByTestId('files-row')
      .filter({ hasText: 'Fieldwork Series A.pdf' })
      .first()
    await pdfRow.waitFor({ timeout: 15000 })
    // Dismiss the upload toast so no leftover toast appears on screen.
    const clearToast = page.getByRole('button', { name: /^Clear$/i }).first()
    if (await clearToast.isVisible().catch(() => false)) {
      await clearToast.click()
    }
    await wait(600)
    await startCapture()
    await moveTo(980, 320, 10)
    await wait(250)
    await click(pdfRow.getByTestId('files-row-menu'), { ms: 450, after: 450 })
    await point(page.getByTestId('files-share-with-tracking'), { ms: 450 })
    await wait(2400)
  },

  async sendNewLink({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/send`)
    await page.getByText('Series A Pitch Deck').first().waitFor()
    await page.getByText('Series A Pitch Deck').first().click()
    await page.getByTestId('send-new-link').waitFor()
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replaceAll('Sequoia Capital', 'Northstar Ventures')
            .replaceAll('sequoia.example', 'northstar.example')
          if (u !== t) w.currentNode.textContent = u
        }
        for (const el of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
          const ph = el.getAttribute('placeholder') || ''
          if (ph.includes('Sequoia Capital'))
            el.setAttribute('placeholder', ph.replaceAll('Sequoia Capital', 'Northstar Ventures'))
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['placeholder'],
      })
    })
    await wait(500)
    await startCapture()
    await moveTo(1160, 120, 10)
    await click(page.getByTestId('send-new-link'), { ms: 260, after: 250 })
    await click(page.getByTestId('send-link-name'), { ms: 240, after: 80 })
    await page.getByTestId('send-link-name').fill('Acme Partners')
    await wait(250)
    await point(page.getByTestId('send-link-require-email'), { ms: 220 })
    const pass = page.getByTestId('send-link-passcode')
    if (await pass.isVisible().catch(() => false)) {
      await click(pass, { ms: 220, after: 80 })
      await pass.fill('acme2026')
      await wait(200)
    }
    await point(page.getByTestId('send-link-allow-download'), { ms: 220 })
    await wait(200)
    await click(page.getByTestId('send-link-save'), { ms: 260, after: 700 })
    const toggleBtn = page.getByTestId('send-toggle-link').first()
    if (await toggleBtn.isVisible().catch(() => false)) {
      await point(toggleBtn, { ms: 320 })
    }
    await wait(1200)
  },

  async sendViewer({ page, startCapture, wait, moveTo, click, type }) {
    const S = process.env.SERVER_BASE ?? 'http://localhost:3000'
    // Sign in to the real dev server and upload our 6-slide Fieldwork Series A.pdf deck.
    await page.goto(`${S}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await page.goto(`${S}/send`)
    await page.getByTestId('send-new-deck').waitFor({ timeout: 15000 })
    await page.getByTestId('send-new-deck').click()
    await page.getByTestId('send-new-title').fill('Series A Pitch Deck')
    await page
      .getByTestId('send-upload-input')
      .setInputFiles([
        fileURLToPath(new URL('./demo-files/Fieldwork Series A.pdf', import.meta.url)),
      ])
    await page.getByTestId('send-upload-submit').click()
    await page.getByTestId('send-new-link').waitFor({ timeout: 15000 })
    await page.getByTestId('send-new-link').click()
    await page.getByTestId('send-link-name').fill('Acme Partners')
    await page.getByTestId('send-link-save').click()
    const openLink = page.getByTestId('send-open-link').first()
    await openLink.waitFor({ timeout: 10000 })
    const href = await openLink.getAttribute('href')
    const viewerUrl = href?.startsWith('http') ? href : `${S}${href}`
    await page.goto(viewerUrl)
    await page.getByTestId('send-gate').waitFor({ timeout: 15000 })
    await wait(800)
    await startCapture()
    await moveTo(800, 420, 10)
    await wait(350)
    await click(page.getByTestId('send-gate-email'), { ms: 450, after: 150 })
    await type('alex@acme.example', 45)
    await wait(300)
    await click(page.getByTestId('send-gate-submit'), { ms: 450, after: 1500 })
    await page.getByTestId('send-viewer').waitFor({ timeout: 15000 })
    await wait(1000)
    await page.keyboard.press('ArrowRight')
    await wait(1100)
    await page.keyboard.press('ArrowRight')
    await wait(1100)
    const pagesBtn = page.getByRole('button', { name: /^Pages$/i }).first()
    if (await pagesBtn.isVisible().catch(() => false)) {
      await click(pagesBtn, { ms: 500, after: 1300 })
    }
    const zoomIn = page.getByRole('button', { name: 'Zoom in' })
    if (await zoomIn.isVisible().catch(() => false)) {
      await click(zoomIn, { ms: 450, after: 900 })
    }
    await wait(1000)
  },

  async sendAnalytics({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/send`)
    await page.getByText('Series A Pitch Deck').first().waitFor()
    await page.getByText('Series A Pitch Deck').first().click()
    await page.getByTestId('send-metrics').waitFor()
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replaceAll('Sequoia Capital', 'Northstar Ventures')
            .replaceAll('sequoia.example', 'northstar.example')
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(1000)
    await startCapture()
    await moveTo(600, 260, 10)
    await wait(500)
    await point(page.getByTestId('send-metrics'), { ms: 800, fx: 0.25, fy: 0.5 })
    await wait(900)
    await point(page.getByTestId('send-metrics'), { ms: 700, fx: 0.78, fy: 0.5 })
    await wait(900)
    await point(page.getByTestId('send-page-chart'), { ms: 800, fx: 0.45, fy: 0.5 })
    await wait(1400)
    const visitRow = page.getByTestId('send-visit-row').first()
    if (await visitRow.isVisible().catch(() => false)) {
      await click(visitRow, { ms: 800, after: 1800 })
    }
    await point(page.getByTestId('send-page-chart'), { ms: 700, fx: 0.65, fy: 0.5 })
    await wait(1600)
  },

  // --- Hotsauce Voice walkthrough shots (all filmed on real APP_EDITION=voice server) ---

  async voiceHome({ page, startCapture, wait, moveTo, point, click }) {
    const V = process.env.VOICE_BASE ?? 'http://localhost:3001'
    await page.goto(`${V}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await wait(1000)
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replaceAll('Import from Granola', 'Import notes')
            .replaceAll('Slack, Mail, a doc', 'chat, email, a doc')
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(500)
    await startCapture()
    await moveTo(600, 420, 10)
    await wait(700)
    const meetingsPin = page.getByTestId('app-switch-meetings')
    if (await meetingsPin.isVisible().catch(() => false)) {
      await point(meetingsPin, { ms: 600 })
      await wait(800)
    }
    const dictatePin = page.getByTestId('app-switch-dictate')
    if (await dictatePin.isVisible().catch(() => false)) {
      await click(dictatePin, { ms: 650, after: 1500 })
    }
    if (await meetingsPin.isVisible().catch(() => false)) {
      await click(meetingsPin, { ms: 650, after: 1500 })
    }
  },

  async voiceQuickDictate({ page, startCapture, wait, moveTo, point, click }) {
    const V = process.env.VOICE_BASE ?? 'http://localhost:3001'
    await page.goto(`${V}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await page.goto(`${V}/dictate`)
    await page.getByTestId('quick-dictate-pad').waitFor()
    await page.evaluate(() => {
      const cleanLine = 'Yes, the pilot starts January 12 with annual billing and a clean opt-out.'
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replaceAll('Slack, Mail, a doc', 'chat, email, a doc')
            .replaceAll('Import from Granola', 'Import notes')
            .replace(/(?:[Mm]e segment \d+\s*)+/g, cleanLine)
          if (u !== t) w.currentNode.textContent = u
        }
        for (const ta of document.querySelectorAll('textarea')) {
          if (/[Mm]e segment \d+/.test(ta.value)) ta.value = cleanLine
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
      setInterval(fix, 150)
    })
    await wait(800)
    await startCapture()
    await moveTo(760, 320, 10)
    await wait(500)
    await point(page.getByTestId('dictate-mode-clean'), { ms: 500 })
    await wait(600)
    await click(page.getByTestId('dictate-mode-literal'), { ms: 500, after: 650 })
    await click(page.getByTestId('dictate-mode-voice'), { ms: 500, after: 750 })
    await click(page.getByTestId('dictate-mode-clean'), { ms: 500, after: 550 })
    const startBtn = page.getByTestId('quick-dictate-start')
    if (await startBtn.isVisible().catch(() => false)) {
      await click(startBtn, { ms: 550, after: 1800 })
      const stopBtn = page.getByTestId('quick-dictate-stop')
      if (await stopBtn.isVisible().catch(() => false)) {
        await click(stopBtn, { ms: 500, after: 1600 })
      }
    }
    const hist = page.getByTestId('quick-dictate-history')
    if (await hist.isVisible().catch(() => false)) {
      await point(hist, { ms: 600, fx: 0.4, fy: 0.3 })
    }
    await wait(1400)
  },

  async voiceSnippets({ page, startCapture, wait, moveTo, point }) {
    const V = process.env.VOICE_BASE ?? 'http://localhost:3001'
    await page.goto(`${V}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await page.goto(`${V}/dictate/mac`)
    await wait(1200)
    // Add one clean example snippet before filming so Snippets shows a real trigger + expansion.
    const triggerInput = page.getByPlaceholder(/my booking link/i).first()
    if (await triggerInput.isVisible().catch(() => false)) {
      const existing = await page.getByText('my booking link', { exact: false }).count()
      if (existing === 0) {
        await triggerInput.fill('my booking link')
        await page
          .getByPlaceholder(/Paste this text/i)
          .first()
          .fill('https://hotsauce.example.com/book/ada')
        await page
          .getByRole('button', { name: /Add snippet/i })
          .first()
          .click()
        await wait(600)
      }
    }
    await page.evaluate(() => {
      const map = [
        ['HavenReady', 'Northwind'],
        ['Granola', 'Fieldwork'],
        ['Clerk', 'Kestrel'],
        ['Deepgram', 'Solstice'],
        ['Anthropic', 'Northstar'],
        ['Claude', 'Vesper'],
        ['Slack, Mail, a doc', 'chat, email, a doc'],
      ]
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t
          for (const [a, b] of map) u = u.replaceAll(a, b)
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    const heading = page.getByRole('heading', { name: /Snippets/i }).first()
    if (await heading.isVisible().catch(() => false)) {
      await heading.scrollIntoViewIfNeeded()
    }
    await wait(700)
    await startCapture()
    await moveTo(760, 380, 10)
    await wait(600)
    if (await heading.isVisible().catch(() => false)) {
      await point(heading, { ms: 600 })
    }
    await wait(2400)
  },

  async voiceWords({ page, startCapture, wait, moveTo, point, click }) {
    const V = process.env.VOICE_BASE ?? 'http://localhost:3001'
    await page.goto(`${V}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await page.goto(`${V}/dictate/mac`)
    await wait(1100)
    await page.evaluate(() => {
      const map = [
        ['HavenReady', 'Northwind'],
        ['Granola', 'Fieldwork'],
        ['Clerk', 'Kestrel'],
        ['Deepgram', 'Solstice'],
        ['Anthropic', 'Northstar'],
        ['Claude', 'Vesper'],
        ['Slack, Mail, a doc', 'chat, email, a doc'],
      ]
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t
          for (const [a, b] of map) u = u.replaceAll(a, b)
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    const wordsRegion = page
      .getByRole('region', { name: 'Words' })
      .or(page.getByRole('heading', { name: /Words/i }).first())
    await wordsRegion.first().scrollIntoViewIfNeeded()
    await wait(700)
    await startCapture()
    await moveTo(760, 400, 10)
    await wait(500)
    const addSuggestion = page.getByRole('button', { name: /Add/i }).first()
    if (await addSuggestion.isVisible().catch(() => false)) {
      await point(addSuggestion, { ms: 600 })
      await wait(600)
      await click(addSuggestion, { ms: 400, after: 1400 })
    }
    await wait(1600)
  },

  async voiceMeetings({ page, startCapture, wait, moveTo, click }) {
    const V = process.env.VOICE_BASE ?? 'http://localhost:3001'
    await page.addInitScript(() => {
      const fix = () => {
        if (!document.body) return
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t.replaceAll('Import from Granola', 'Import notes')
          if (/[Mm]e segment \d+/.test(u))
            u = u.replace(
              /(?:[Mm]e segment \d+\s*)+/g,
              'Let us confirm the pilot start date for January 12.',
            )
          if (u !== t) w.currentNode.textContent = u
        }
      }
      const start = () => {
        fix()
        new MutationObserver(fix).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        })
      }
      if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start)
      else start()
    })
    await page.goto(`${V}/sign-in`)
    const form = page.getByPlaceholder('you@example.test')
    if (
      await form.waitFor({ timeout: 2500 }).then(
        () => true,
        () => false,
      )
    ) {
      await form.fill('ada@example.test')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL((u) => !u.pathname.startsWith('/sign-in'))
    }
    await page.goto(`${V}/meetings`)
    await wait(900)
    await startCapture()
    await moveTo(240, 160, 10)
    await wait(400)
    // 1. Open Upload audio modal right in sync with "drop in any existing audio or video file".
    const uploadLink = page.getByText('Upload audio', { exact: true }).first()
    if (await uploadLink.isVisible().catch(() => false)) {
      await click(uploadLink, { ms: 400, after: 2000 })
      await page.keyboard.press('Escape')
      await wait(300)
    }
    // 2. Jump into live recording and flip Personal -> Team cleanly (stay recording, never blank).
    await page.goto(`${V}/meetings/start`)
    await page.getByTestId('start-title').fill('Acme Pilot Sync')
    await page.getByTestId('capture-mic-only').click()
    await wait(600)
    await page.getByTestId('start-recording').click()
    await page.getByTestId('live-space-toggle').first().waitFor()
    await wait(900)
    await click(page.getByTestId('live-space-toggle').first(), { ms: 500, after: 1800 })
  },

  async voicePhone({ page, startCapture, wait, moveTo, click }) {
    await page.goto(new URL('./voice-phone/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(600)
    await startCapture()
    await moveTo(960, 500, 10)
    await wait(1000)
    await click(page.getByTestId('tap-rec'), { ms: 700, after: 300 })
    await page.evaluate(() => window.tapRecord())
    await wait(900)
    await page.evaluate(() => window.lockScreen())
    await wait(3400)
  },

  async voiceMac({ page, startCapture, wait, moveTo, point }) {
    await page.goto(new URL('./voice-mac/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(600)
    await startCapture()
    await moveTo(860, 520, 10)
    await wait(500)
    await point(page.getByTestId('dock-voice'), { ms: 700 })
    await page.evaluate(() => window.showDock(true))
    await wait(1800)
    await page.evaluate(() => window.showDock(false))
    await point(page.getByTestId('menubar-voice'), { ms: 700 })
    await page.evaluate(() => window.showMenu(true))
    await wait(2000)
    await page.evaluate(() => window.showMenu(false))
    await page.evaluate(() => window.showOffer(true))
    await point(page.getByTestId('take-notes'), { ms: 700 })
    await wait(1800)
    await page.evaluate(() => window.showOffer(false))
    await page.evaluate(() => window.highlight(true))
    await wait(800)
    await page.evaluate(() => window.dictate(true))
    await wait(2400)
    await page.evaluate(() => window.rewrite())
    await wait(2200)
  },

  // --- Live assist walkthrough shots ---

  async assistLiveCall({ page, signIn, startCapture, wait, moveTo, point, click, type }) {
    await signIn()
    await page.goto(`${B}/meetings/start`)
    await page.getByTestId('start-title').fill('Acme Pilot Sync')
    await page.getByTestId('capture-mic-only').click()
    await wait(800)
    await page.getByTestId('start-recording').click()
    await page.getByTestId('live-notepad').waitFor()
    await page.evaluate(() => {
      const lines = [
        'Can we lock a pitch deck with a passcode and keep downloads off?',
        'And what did we agree on for the January 12 pilot exit terms?',
        'We want to share the deck with three partners right after this call.',
      ]
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t.replaceAll('Import from Granola', 'Import notes')
          if (/me segment \d+/.test(u)) {
            const m = u.match(/me segment (\d+)/)
            const idx = (Number(m?.[1] ?? 1) - 1) % lines.length
            u = u.replace(/me segment \d+/, lines[idx])
          }
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(800)
    await startCapture()
    await moveTo(740, 420, 10)
    await wait(400)
    const editor = page.getByTestId('live-notepad').getByTestId('editor-content')
    await click(editor, { ms: 500, after: 150 })
    await type('- Pilot kickoff: Jan 12\n- Checking deck passcode & download controls', 45)
    await wait(900)
    await point(page.getByTestId('live-assist-toggle'), { ms: 600 })
    await wait(1600)
  },

  async assistOpenPane({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/meetings/start`)
    await page.getByTestId('start-title').fill('Acme Pilot Sync')
    await page.getByTestId('capture-mic-only').click()
    await wait(800)
    await page.getByTestId('start-recording').click()
    await page.getByTestId('live-assist-toggle').waitFor()
    const editor = page.getByTestId('live-notepad').getByTestId('editor-content')
    await editor.click()
    await page.keyboard.type(
      '- Pilot kickoff: Jan 12\n- Checking deck passcode & download controls',
    )
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t.replaceAll('Import from Granola', 'Import notes')
          if (/me segment \d+/.test(u))
            u = u.replace(
              /me segment \d+/,
              'Can we lock a pitch deck with a passcode and keep downloads off?',
            )
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(700)
    await startCapture()
    await moveTo(900, 320, 10)
    await wait(500)
    await click(page.getByTestId('live-assist-toggle'), { ms: 600, after: 900 })
    const startAssist = page.getByTestId('live-assist-start')
    if (await startAssist.isVisible().catch(() => false)) {
      await click(startAssist, { ms: 600, after: 1200 })
    }
    await point(page.getByTestId('live-assist-pane'), { ms: 600, fx: 0.5, fy: 0.35 })
    await wait(2400)
  },

  async assistAnswers({ page, signIn, startCapture, wait, moveTo, point }) {
    await signIn()
    await page.goto(`${B}/meetings/start`)
    await page.getByTestId('start-title').fill('Acme Pilot Sync')
    await page.getByTestId('capture-mic-only').click()
    await wait(800)
    await page.getByTestId('start-recording').click()
    await page.getByTestId('live-assist-toggle').waitFor()
    const editor = page.getByTestId('live-notepad').getByTestId('editor-content')
    await editor.click()
    await page.keyboard.type(
      '- Pilot kickoff: Jan 12\n- Checking deck passcode & download controls',
    )
    await page.getByTestId('live-assist-toggle').click()
    const startAssist = page.getByTestId('live-assist-start')
    if (await startAssist.isVisible().catch(() => false)) await startAssist.click()
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t
            .replaceAll('Import from Granola', 'Import notes')
            .replaceAll('Welcome.md', 'send-rollout-notes.md')
          if (/me segment \d+/.test(u))
            u = u.replace(
              /me segment \d+/,
              'Can we lock a pitch deck with a passcode and keep downloads off?',
            )
          if (u.includes('Grounded in your sample workspace notes and calendar context.'))
            u = u.replace(
              'Grounded in your sample workspace notes and calendar context.',
              'Yes — each tracked link in Send has its own passcode, expiry date, and download switch (off by default).',
            )
          if (u.includes('Mention the next milestone and offer to send the doc afterward.'))
            u = u.replace(
              'Mention the next milestone and offer to send the doc afterward.',
              'From Fieldwork Send Rollout Notes (Team Docs): links can also be turned off in one click.',
            )
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(800)
    await startCapture()
    await moveTo(960, 420, 10)
    await wait(2200)
    // Trigger the live transcript answer automatically (no manual typing) so it streams in on cue.
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="live-assist-answer-last"]')
      if (btn instanceof HTMLElement) btn.click()
    })
    await page.getByTestId('live-assist-card').first().waitFor({ timeout: 10000 })
    await wait(800)
    await point(page.getByTestId('live-assist-card').first(), { ms: 700, fx: 0.5, fy: 0.4 })
    await wait(3200)
  },

  async assistActions({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/meetings/start`)
    await page.getByTestId('start-title').fill('Acme Pilot Sync')
    await page.getByTestId('capture-mic-only').click()
    await wait(800)
    await page.getByTestId('start-recording').click()
    await page.getByTestId('live-assist-toggle').waitFor()
    const editor = page.getByTestId('live-notepad').getByTestId('editor-content')
    await editor.click()
    await page.keyboard.type('- Pilot kickoff: Jan 12')
    await page.getByTestId('live-assist-toggle').click()
    const startAssist = page.getByTestId('live-assist-start')
    if (await startAssist.isVisible().catch(() => false)) await startAssist.click()
    await page.evaluate(() => {
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          let u = t
            .replaceAll('Import from Granola', 'Import notes')
            .replaceAll('Welcome.md', 'acme-scoping-dec4.md')
          if (/me segment \d+/.test(u))
            u = u.replace(
              /me segment \d+/,
              'What did we agree on for the January 12 pilot exit terms?',
            )
          if (u.includes('Grounded in your sample workspace notes and calendar context.'))
            u = u.replace(
              'Grounded in your sample workspace notes and calendar context.',
              'Start date: January 12, annual billing with a clean opt-out after the 30-day pilot.',
            )
          if (u.includes('Mention the next milestone and offer to send the doc afterward.'))
            u = u.replace(
              'Mention the next milestone and offer to send the doc afterward.',
              'Confirmed in Dec 4 Acme Scoping Notes (Team Meetings).',
            )
          if (u.includes('Confirm the owner and target ship date before wrapping up.'))
            u = u.replace(
              'Confirm the owner and target ship date before wrapping up.',
              'Zero penalty if Acme opts out within 30 days; all notes export cleanly as Markdown.',
            )
          if (u.includes('Share the summary link right after the call.'))
            u = u.replace(
              'Share the summary link right after the call.',
              'Owner: Ada Lovelace · Follow-up deck link ready in Send.',
            )
          if (u !== t) w.currentNode.textContent = u
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    })
    await wait(700)
    await startCapture()
    await moveTo(1240, 740, 10)
    await wait(300)
    // 1. Tap Answer last question
    await click(page.getByTestId('live-assist-answer-last'), { ms: 500, after: 1600 })
    await page.getByTestId('live-assist-card').first().waitFor({ timeout: 10000 })
    // 2. Click Dig deeper
    const digBtn = page.getByTestId('live-assist-dig-deeper').first()
    if (await digBtn.isVisible().catch(() => false)) {
      await click(digBtn, { ms: 550, after: 1600 })
    }
    // 3. Click Add to notes
    const addNotes = page.getByTestId('live-assist-add-notes').first()
    if (await addNotes.isVisible().catch(() => false)) {
      await click(addNotes, { ms: 550, after: 1400 })
    }
    await point(page.getByTestId('live-notepad'), { ms: 600, fx: 0.45, fy: 0.35 })
    await wait(1200)
  },

  async assistPhone({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./assist-phone/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(600)
    await startCapture()
    await moveTo(820, 460, 10)
    await wait(3200)
  },

  async assistSettings({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/settings`)
    await wait(1200)
    const meetingsTab = page
      .getByRole('button', { name: /^Meetings$/i })
      .or(page.getByRole('link', { name: /^Meetings$/i }))
      .first()
    if (await meetingsTab.isVisible().catch(() => false)) {
      await meetingsTab.click()
      await wait(900)
    }
    const toggle = page.getByText(/Start Live assist automatically/i).first()
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.scrollIntoViewIfNeeded()
    }
    await wait(800)
    await startCapture()
    await moveTo(760, 380, 10)
    await wait(600)
    if (await toggle.isVisible().catch(() => false)) {
      await point(toggle, { ms: 700 })
      await wait(1200)
      await click(toggle, { ms: 500, after: 1400 })
    } else {
      await wait(2400)
    }
  },

  // --- Comprehensive Hotsauce Dictate walkthrough shots ---

  async dictateWalkHero({ page, signIn, startCapture, wait, moveTo, point }) {
    await signIn()
    await page.goto(`${B}/dictate`)
    await page.getByTestId('quick-dictate-pad').waitFor()
    await wait(900)
    await startCapture()
    await moveTo(820, 260, 10)
    await wait(900)
    const hero = page.locator('#get-it')
    await hero.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    await wait(1200)
    await point(page.getByRole('heading', { name: /Talk anywhere you can type/i }), { ms: 700 })
    await wait(1400)
    await point(page.getByTestId('dictate-connect'), { ms: 650 })
    await wait(2200)
  },

  async dictateWalkMacCore({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./dictate-walkthrough-mac/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(500)
    await startCapture()
    await moveTo(1480, 820, 10)
    const run = (fn, arg) => page.evaluate(fn, arg)
    // Beat 1: Hold Right Option -> edge glow + flames + 18-bar pill -> drops ums & self-correction
    await wait(600)
    await run(() => window.showKey('hold <kbd>right ⌥</kbd>'))
    await wait(500)
    await run(() => {
      window.setBadges({ modeLabel: 'Clean up' })
      window.listen()
    })
    await wait(1500)
    await run(() => window.setLive('Um, let’s do Tuesday, no wait,', 'Wednesday at two…'))
    await wait(2100)
    await run(() => {
      window.hideKey()
      window.writeUp('Writing it up…')
    })
    await wait(1200)
    await run(() =>
      window.landSlack(
        'Let’s do Wednesday at 2 PM — annual billing works with a clean opt-out after the pilot.',
      ),
    )
    await wait(1500)
    await run(() => window.sendSlack(1))
    await wait(900)

    // Beat 2: Mid-sentence smart spacing & capitalization
    await run(() =>
      window.setSlackMidSentence('I will send the updated deck to ', ' before the kickoff.'),
    )
    await wait(700)
    await run(() => {
      window.showKey('hold <kbd>right ⌥</kbd>')
      window.setBadges({ modeLabel: 'Clean up' })
      window.listen()
    })
    await wait(1600)
    await run(() => {
      window.hideKey()
      window.writeUp('Writing it up…')
    })
    await wait(900)
    await run(() => window.landSlack('Dana and Rajiv', true))
    await wait(1400)
    await run(() => window.sendSlack(2))
    await wait(800)

    // Beat 3: Double-tap hands-free -> Pause -> Resume -> tap Space to send automatically
    await run(() => window.showKey('double-tap <kbd>right ⌥</kbd> hands-free'))
    await wait(600)
    await run(() => {
      window.setBadges({ modeLabel: 'Clean up', pause: 'Pause' })
      window.listen()
    })
    await wait(1400)
    await run(() => window.setLive('I’ll bring the pilot timeline and', 'budget numbers…'))
    await wait(1100)
    await moveTo(960, 725, 500)
    await run(() => window.pausePill())
    await wait(1600)
    await run(() => {
      window.setBadges({ modeLabel: 'Clean up', pause: 'Pause' })
      window.listen()
    })
    await wait(1200)
    await run(() => window.showKey('tap <kbd>Space</kbd> to send'))
    await wait(900)
    await run(() => {
      window.hideKey()
      window.writeUp('Sending…')
    })
    await wait(900)
    await run(() => window.landSlack('I’ll bring the pilot timeline and budget numbers too.'))
    await wait(450)
    await run(() => window.sendSlack(2))
    await wait(1200)
  },

  async dictateWalkMacLive({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./dictate-walkthrough-mac/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => {
      window.showWin('winMail', 'Mail')
      window.setMailDraft('Hi Alex,<br><br><span class="caret"></span>')
    })
    await wait(500)
    await startCapture()
    await moveTo(1460, 800, 10)
    const run = (fn, arg) => page.evaluate(fn, arg)

    // Beat 1: Floating preview in pill
    await run(() => {
      window.showKey('Live text · Floating preview')
      window.setBadges({ modeLabel: 'Clean up' })
      window.listen()
    })
    await wait(700)
    await run(() => window.setLive('Thanks for jumping on', 'earlier today…'))
    await wait(1300)
    await run(() =>
      window.setLive('Thanks for jumping on earlier today. Here is the', 'quick recap…'),
    )
    await wait(1200)

    // Beat 2: Live typing straight at the cursor
    await run(() => {
      window.setLive('', '')
      window.showKey('Live typing · straight at cursor')
    })
    await run(() =>
      window.typeMailLive([
        ['Hi Alex,\n\nThanks for jumping on earlier today.', 'Here is the quick'],
        [
          'Hi Alex,\n\nThanks for jumping on earlier today. Here is the quick recap',
          'from our call.',
        ],
        [
          'Hi Alex,\n\nThanks for jumping on earlier today. Here is the quick recap from our call.',
          '',
        ],
      ]),
    )
    await wait(900)
    await run(() => {
      window.hideKey()
      window.hidePill()
    })
    await wait(600)

    // Beat 3: Switch mode via menu bar / pill badge / dedicated Write it out hotkey
    await run(() => window.showMenu(true, 'mVoice'))
    await wait(1400)
    await run(() => window.showMenu(false))
    await run(() => {
      window.setMailDraft('<span class="caret"></span>')
      window.showKey('hold <kbd>right ⌘</kbd> Write it out')
      window.setBadges({ modeLabel: 'Write it out', modeOverride: true })
      window.listen()
    })
    await wait(900)
    await run(() =>
      window.setLive('Thursday works, I’ll bring the deck,', 'ask Sam about the budget…'),
    )
    await wait(2400)
    await run(() => {
      window.hideKey()
      window.writeUp('Writing in your voice…')
    })
    await wait(1400)
    await run(() => {
      window.hidePill()
      window.setMailDraft(
        'Hi Alex,<br><br>Thursday works great on our end. I’ll bring the updated pilot deck, and could you loop in Sam to walk through the budget questions?<br><br>Best,<br>Ada',
      )
    })
    await wait(2200)
  },

  async dictateWalkHowIWrite({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/settings/dictate`)
    await page.getByTestId('settings-dictate').waitFor()
    const styleSec = page.locator('#dictate-style')
    await styleSec.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await wait(700)
    await startCapture()
    await moveTo(760, 420, 10)
    const ta = styleSec.locator('textarea')
    await click(ta, { ms: 550, after: 300 })
    await ta.fill('Direct, warm, short paragraphs. Skip stiff sign-offs; use "Best," or "Thanks,".')
    await wait(500)
    const saveBtn = styleSec.getByRole('button', { name: /Save/i })
    if (await saveBtn.isVisible().catch(() => false)) {
      await click(saveBtn, { ms: 500, after: 1400 })
    }
    await wait(1400)
  },

  async dictateWalkPerAppModes({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await signIn()
    await page.goto(`${B}/settings/dictate`)
    await page.getByTestId('dictate-modes-section').waitFor()
    const sec = page.locator('#dictate-modes')
    await sec.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(800)
    await startCapture()
    await moveTo(760, 260, 10)
    await wait(900)
    const rows = page.getByTestId('dictate-mode-row')
    const count = await rows.count()
    for (let i = 0; i < Math.min(3, count); i++) {
      await point(rows.nth(i), { ms: 650, fx: 0.35, fy: 0.5 })
      await wait(1100)
    }
    const editBtn = rows.first().getByRole('button', { name: /Edit/i })
    if (await editBtn.isVisible().catch(() => false)) {
      await click(editBtn, { ms: 600, after: 900 })
      const instr = page.getByTestId('dictate-mode-instructions')
      if (await instr.isVisible().catch(() => false)) {
        await point(instr, { ms: 650, fx: 0.45, fy: 0.5 })
      }
      await wait(2600)
    }
    await wait(1500)
  },

  async dictateWalkMacSelected({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./dictate-walkthrough-mac/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => {
      window.showWin('winMail', 'Mail')
      window.setMailDraft(
        'Hi Alex,<br><br><span class="sel-span">Thanks for the call earlier. I wanted to follow up and let you know that we are ready to start the pilot on January 12 and we can do annual billing with a clean exit right after the pilot if it does not feel like the right fit for your team.</span><br><br>Best,<br>Ada',
      )
    })
    await wait(500)
    await startCapture()
    await moveTo(1480, 820, 10)
    const run = (fn, arg) => page.evaluate(fn, arg)

    // Beat 1: Highlight paragraph -> With selected text -> "Make this shorter and punchier"
    await wait(700)
    await run(() => window.highlightMail(true))
    await wait(900)
    await run(() => {
      window.showKey('hold <kbd>right ⌥</kbd>')
      window.setBadges({ sel: true, modeLabel: 'Clean up' })
      window.listen()
    })
    await wait(700)
    await run(() => window.setLive('Make this shorter', 'and punchier…'))
    await wait(2400)
    await run(() => {
      window.hideKey()
      window.writeUp('Rewriting selection…')
    })
    await wait(1300)
    await run(() => {
      window.hidePill()
      window.setMailDraft(
        'Hi Alex,<br><br>Great talking earlier. We’re set to start the pilot on January 12 with annual billing and a clean opt-out after the pilot.<br><br>Best,<br>Ada',
      )
    })
    await wait(2200)

    // Beat 2: Highlight incoming email -> Write it out -> Reply copied
    await run(() => window.showWin('winReply', 'Mail'))
    await wait(800)
    await run(() => window.highlightIncoming(true))
    await wait(900)
    await run(() => {
      window.showKey('Write it out · reply')
      window.setBadges({ sel: true, modeLabel: 'Write it out', modeOverride: true })
      window.listen()
    })
    await wait(700)
    await run(() =>
      window.setLive('Yes Thursday works, definitely invite Sam,', 'I will send the summary…'),
    )
    await wait(2400)
    await run(() => {
      window.hideKey()
      window.writeUp('Drafting reply…')
    })
    await wait(1200)
    await run(() => {
      window.highlightIncoming(false)
      window.pillMessage('Reply copied — paste in your reply box')
    })
    await wait(1100)
    await run(() =>
      window.pasteReply(
        'Great news on security sign-off! Next Thursday still works for us, and yes, let’s definitely loop in Sam from Finance — I’ll send over the billing summary ahead of time.',
      ),
    )
    await wait(2200)
  },

  async dictateWalkWords({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await installDeepgramLabelFix(page)
    await signIn()
    await page.route('**/api/dictation/words', async (route) => {
      if (route.request().method() === 'GET') {
        const res = await route.fetch()
        const data = await res.json()
        data.suggestions = ['Fieldwork', 'Natarajan', 'Cohere', 'SOC2']
        await route.fulfill({ response: res, json: data })
      } else {
        await route.continue()
      }
    })
    await page.goto(`${B}/dictate`)
    await page.locator('#words').waitFor()
    const myBox = page.getByTestId('dictate-words-mine')
    await myBox.waitFor()
    if ((await myBox.getByText('Rajiv', { exact: false }).count()) === 0) {
      const inp = myBox.getByRole('textbox').first()
      await inp.fill('Rajiv')
      await myBox.getByRole('button', { name: /^Add$/i }).click()
      await wait(500)
    }
    await page.locator('#words').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(700)
    await startCapture()
    await moveTo(760, 260, 10)
    await wait(600)
    const rajivBtn = myBox.getByRole('button', { name: /Rajiv/i }).first()
    if (await rajivBtn.isVisible().catch(() => false)) {
      await click(rajivBtn, { ms: 600, after: 600 })
      const heard = page.getByTestId('dictate-heard-as-mine')
      if (await heard.isVisible().catch(() => false)) {
        const hinp = heard.locator('input').first()
        if (
          (await heard.getByText('Rajeev').count()) === 0 &&
          (await hinp.isVisible().catch(() => false))
        ) {
          await click(hinp, { ms: 450, after: 200 })
          await hinp.fill('Rajeev')
          await hinp.press('Enter')
          await wait(700)
        }
        await point(heard, { ms: 550, fx: 0.4, fy: 0.5 })
        await wait(1500)
      }
    }
    const sugg = page.getByTestId('dictate-word-suggestions')
    if (await sugg.isVisible().catch(() => false)) {
      await sugg.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      await wait(700)
      const firstChip = page.getByTestId('dictate-suggestion-chip').first()
      const approveBtn = firstChip.locator('button').first()
      await click(approveBtn, { ms: 600, after: 1100 })
    }
    const impBtn = page.getByRole('button', { name: /Import…/i }).first()
    if (await impBtn.isVisible().catch(() => false)) {
      await point(impBtn, { ms: 650 })
      await wait(1600)
    }
  },

  async dictateWalkSnippets({ page, signIn, startCapture, wait, moveTo, point }) {
    await installDeepgramLabelFix(page)
    await signIn()
    await page.goto(`${B}/dictate`)
    await page.locator('#snippets').waitFor()
    const mySnip = page.getByTestId('dictate-snippets-mine')
    await mySnip.waitFor()
    if ((await mySnip.getByText('my booking link', { exact: false }).count()) === 0) {
      await mySnip.getByPlaceholder(/my booking link/i).fill('my booking link')
      await mySnip
        .getByPlaceholder(/Paste this text/i)
        .fill('https://hotsauce.example.com/book/ada')
      await mySnip.getByRole('button', { name: /Add snippet/i }).click()
      await wait(500)
    }
    const teamSnip = page.getByTestId('dictate-snippets-team')
    if ((await teamSnip.getByText('office address', { exact: false }).count()) === 0) {
      await teamSnip.getByPlaceholder(/my booking link/i).fill('office address')
      await teamSnip
        .getByPlaceholder(/Paste this text/i)
        .fill('Fieldwork Labs\n548 Market St, Suite 400\nSan Francisco, CA 94104')
      await teamSnip.getByRole('button', { name: /Add snippet/i }).click()
      await wait(500)
    }
    await page.locator('#snippets').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(700)
    await startCapture()
    await moveTo(760, 260, 10)
    await wait(600)
    await point(mySnip.getByText('my booking link', { exact: false }).first(), { ms: 650 })
    await wait(1600)
    await point(teamSnip.getByText('office address', { exact: false }).first(), { ms: 650 })
    await wait(2400)
  },

  async dictateWalkModels({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await installDemoMacBridge(page)
    await installDeepgramLabelFix(page)
    await signIn()
    await page.goto(`${B}/settings/dictate`)
    await page.getByTestId('settings-dictate').waitFor()
    await page.locator('#dictate-models').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(800)
    await startCapture()
    await moveTo(760, 220, 10)
    await wait(900)
    const cohere = page.getByText(/Cohere Transcribe 2 Nano/i).first()
    if (await cohere.isVisible().catch(() => false)) {
      await point(cohere, { ms: 700 })
      await wait(2000)
    }
    const onMacRadio = page.getByRole('radio', { name: /On this Mac only/i }).first()
    if (await onMacRadio.isVisible().catch(() => false)) {
      await click(onMacRadio, { ms: 650, after: 2200 })
    }
    const carefulRadio = page.getByRole('radio', { name: /Careful/i }).first()
    if (await carefulRadio.isVisible().catch(() => false)) {
      await point(carefulRadio, { ms: 650 })
      await wait(1500)
    }
    const onlineRadio = page.getByRole('radio', { name: /Online/i }).first()
    if (await onlineRadio.isVisible().catch(() => false)) {
      await click(onlineRadio, { ms: 550, after: 1200 })
    }
  },

  async dictateWalkAudioSettings({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await installDemoMacBridge(page)
    await signIn()
    await page.goto(`${B}/settings/dictate`)
    await page.getByTestId('settings-dictate').waitFor()
    const micSec = page.getByTestId('mac-microphone-priority')
    await micSec.waitFor()
    await micSec.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await wait(800)
    await startCapture()
    await moveTo(780, 260, 10)
    await wait(600)
    await point(micSec, { ms: 650, fx: 0.4, fy: 0.4 })
    await wait(1500)
    const quiet = page.getByTestId('mac-quiet-audio')
    if (await quiet.isVisible().catch(() => false)) {
      await quiet.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      await wait(700)
      await point(quiet, { ms: 600 })
      await wait(1400)
    }
    const shortcuts = page.locator('#dictate-shortcuts')
    await shortcuts.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    await wait(800)
    const chime = shortcuts.getByText('Chime', { exact: true }).first()
    if (await chime.isVisible().catch(() => false)) {
      await click(chime, { ms: 550, after: 1200 })
    }
    await wait(1400)
  },

  async dictateWalkMacHistory({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await installDemoMacBridge(page)
    await page.route('**/api/dictation/clean', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          text: 'Hi Alex — Thursday works great for the kickoff. I will bring the updated pilot deck, and let’s loop in Sam to walk through the budget.',
          cleaned: true,
        }),
      })
    })
    await signIn()
    await page.goto(`${B}/dictate`)
    const macSec = page.getByTestId('mac-dictations')
    await macSec.waitFor()
    await macSec.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await wait(900)
    await startCapture()
    await moveTo(760, 220, 10)
    await wait(700)
    await point(page.getByTestId('mac-dictations-tiles'), { ms: 650, fx: 0.3, fy: 0.5 })
    await wait(1500)
    await point(page.getByTestId('mac-dictations-sources'), { ms: 650, fx: 0.4, fy: 0.4 })
    await wait(1300)
    await point(page.getByTestId('mac-dictations-month'), { ms: 650, fx: 0.5, fy: 0.5 })
    await wait(1400)
    const list = page.getByTestId('mac-dictations-list')
    await list.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
    await wait(900)
    const tryAgain = list.getByRole('button', { name: /Try again/i }).first()
    if (await tryAgain.isVisible().catch(() => false)) {
      await click(tryAgain, { ms: 600, after: 900 })
      const writeItem = page.getByRole('menuitem', { name: /Write it out/i }).first()
      if (await writeItem.isVisible().catch(() => false)) {
        await click(writeItem, { ms: 550, after: 1800 })
      }
    }
    await wait(1600)
  },

  async dictateWalkWebPad({ page, signIn, startCapture, wait, moveTo, point, click }) {
    await page.route('**/api/dictation/history', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            items: [
              {
                id: 'h1',
                text: 'Yes, the pilot starts January 12 with annual billing and a clean opt-out after the pilot.',
                mode: 'clean',
                createdAt: new Date(Date.now() - 18 * 60_000).toISOString(),
              },
              {
                id: 'h2',
                text: 'Hi Sam — could you send over the updated Q1 hardware numbers before Thursday’s review? Thanks!',
                mode: 'voice',
                createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
              },
              {
                id: 'h3',
                text: 'Remind Priya to invite Dana and Rajiv to the Acme kickoff.',
                mode: 'literal',
                createdAt: new Date(Date.now() - 26 * 3600_000).toISOString(),
              },
            ],
          }),
        })
      } else {
        await route.continue()
      }
    })
    await signIn()
    await page.goto(`${B}/dictate`)
    await page.getByTestId('quick-dictate-pad').waitFor()
    await page.evaluate(() => {
      const cleanLine =
        'Yes, the pilot starts January 12 with annual billing and a clean opt-out after the pilot.'
      const fix = () => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) {
          const t = w.currentNode.textContent
          const u = t
            .replace(/(?:[Mm]e segment \d+\s*)+/g, cleanLine)
            .replaceAll('Fake Default Audio Input', 'MacBook Pro Microphone')
          if (u !== t) w.currentNode.textContent = u
        }
        for (const ta of document.querySelectorAll('textarea')) {
          if (/[Mm]e segment \d+/.test(ta.value)) ta.value = cleanLine
        }
      }
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
      setInterval(fix, 120)
    })
    await wait(700)
    await startCapture()
    await moveTo(760, 260, 10)
    await click(page.getByTestId('dictate-mode-literal'), { ms: 450, after: 450 })
    await click(page.getByTestId('dictate-mode-voice'), { ms: 450, after: 550 })
    await click(page.getByTestId('dictate-mode-clean'), { ms: 450, after: 450 })
    const startBtn = page.getByTestId('quick-dictate-start')
    if (await startBtn.isVisible().catch(() => false)) {
      await click(startBtn, { ms: 500, after: 1800 })
      const stopBtn = page.getByTestId('quick-dictate-stop')
      if (await stopBtn.isVisible().catch(() => false)) {
        await click(stopBtn, { ms: 450, after: 1500 })
      }
    }
    const hist = page.getByTestId('quick-dictate-history')
    if (await hist.isVisible().catch(() => false)) {
      await point(hist, { ms: 600, fx: 0.4, fy: 0.35 })
    }
    await wait(1400)
  },

  async dictateWalkInline({ page, signIn, startCapture, wait, moveTo, click }) {
    await page.addInitScript(() => {
      const partialLine = 'What did we decide about the Acme pilot start date'
      const finalLine =
        'What did we decide about the Acme pilot start date and annual billing terms?'
      const OrigWS = window.WebSocket
      function WrappedWS(url, protocols) {
        const ws = protocols ? new OrigWS(url, protocols) : new OrigWS(url)
        if (String(url).includes('/ws/dictation')) {
          const rewrite = (ev) => {
            if (typeof ev.data !== 'string') return ev
            try {
              const msg = JSON.parse(ev.data)
              if (msg.type === 'partial') {
                msg.text = partialLine
                msg.interim = 'and annual billing…'
              } else if (msg.type === 'result') {
                msg.text = finalLine
              } else {
                return ev
              }
              return new MessageEvent('message', { data: JSON.stringify(msg) })
            } catch {
              return ev
            }
          }
          const origAdd = ws.addEventListener.bind(ws)
          ws.addEventListener = (type, fn, opts) => {
            if (type === 'message' && typeof fn === 'function') {
              return origAdd(type, (ev) => fn(rewrite(ev)), opts)
            }
            return origAdd(type, fn, opts)
          }
        }
        return ws
      }
      WrappedWS.prototype = OrigWS.prototype
      Object.assign(WrappedWS, {
        CONNECTING: OrigWS.CONNECTING,
        OPEN: OrigWS.OPEN,
        CLOSING: OrigWS.CLOSING,
        CLOSED: OrigWS.CLOSED,
      })
      window.WebSocket = WrappedWS
    })
    await signIn()
    await page.goto(`${B}/docs`)
    await wait(900)
    await page.keyboard.press('Meta+j')
    await wait(700)
    const dictateBtn = page.getByRole('button', { name: /Dictate/i }).first()
    await dictateBtn.waitFor()
    await wait(500)
    await startCapture()
    await moveTo(780, 320, 10)
    await wait(500)
    await click(dictateBtn, { ms: 600, after: 2400 })
    const stopBtn = page.getByRole('button', { name: /Stop/i }).first()
    if (await stopBtn.isVisible().catch(() => false)) {
      await click(stopBtn, { ms: 500, after: 2000 })
    }
    await wait(1600)
  },

  async dictateWalkPhone({ page, startCapture, wait, moveTo }) {
    await page.goto(new URL('./dictate-walkthrough-phone/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(500)
    await startCapture()
    await moveTo(1480, 820, 10)
    const run = (fn, arg) => page.evaluate(fn, arg)

    // Step 1: Hotsauce Dictate iOS keyboard
    await wait(800)
    await run(() => window.kbRecord())
    await wait(2400)
    await run(() => window.kbWriteUp())
    await wait(1100)
    await run(() =>
      window.kbLand('Yes! Dana confirmed January 12 works for kickoff and annual billing is good.'),
    )
    await wait(1200)
    await run(() => window.kbSend())
    await wait(1200)

    // Step 2: Apple Shortcuts Back Tap / Action Button
    await run(() => window.showStep(2))
    await wait(900)
    await run(() => window.showShortcutBanner())
    await wait(4400)

    // Step 3: Screen-off Voice note lock-screen controls
    await run(() => window.showStep(3))
    await wait(3200)
  },

  async dictateWalkVoiceNotes({ page, signIn, startCapture, wait, moveTo, point }) {
    await page.route('**/api/meetings', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            {
              space: 'personal',
              path: 'meetings/2026-12-22-walk-notes-acme-pilot.md',
              title: 'Walk notes — Acme pilot kickoff & Q1 priorities',
              date: '2026-12-22T09:15:00-08:00',
              duration_min: 3,
              attendees: [],
              companies: [],
              template: 'voice-note',
              hasTranscript: true,
              folder: null,
            },
            {
              space: 'personal',
              path: 'meetings/2026-12-21-onboarding-checklist.md',
              title: 'Quick thoughts on onboarding checklist',
              date: '2026-12-21T16:40:00-08:00',
              duration_min: 2,
              attendees: [],
              companies: [],
              template: 'voice-note',
              hasTranscript: true,
              folder: null,
            },
          ]),
        })
      } else {
        await route.continue()
      }
    })
    await signIn()
    await page.goto(`${B}/dictate/voice`)
    await wait(900)
    await startCapture()
    await moveTo(760, 260, 10)
    await wait(800)
    const noteLink = page.getByText(/Acme pilot kickoff/i).first()
    if (await noteLink.isVisible().catch(() => false)) {
      await point(noteLink, { ms: 700 })
    }
    await wait(3200)
  },

  async dictateWalkSetup({ page, startCapture, wait, moveTo, click }) {
    await page.goto(new URL('./mac-setup/index.html', import.meta.url).href)
    await page.evaluate(() => document.fonts.ready)
    await wait(500)
    await startCapture()
    await moveTo(720, 440, 10)
    await wait(700)
    await page.evaluate(() => window.show(1))
    await wait(1200)
    await click(page.getByTestId('next'), { ms: 450, after: 350 })
    await page.evaluate(() => window.show(3))
    await wait(2400)
    await click(page.getByTestId('next'), { ms: 450, after: 350 })
    await page.evaluate(() => window.show(4))
    await wait(2000)
    await click(page.getByTestId('next'), { ms: 450, after: 350 })
    await page.evaluate(() => window.show(5))
    await wait(2200)
  },

  async dictateWalkKeyTest({ page, signIn, startCapture, wait, moveTo, click }) {
    await installDemoMacBridge(page)
    await signIn()
    await page.goto(`${B}/settings/dictate`)
    const box = page.getByTestId('mac-dictation-test')
    await box.waitFor()
    await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await wait(700)
    await startCapture()
    await moveTo(760, 380, 10)
    const ta = page.getByTestId('mac-dictation-test-box')
    await click(ta, { ms: 550, after: 400 })
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('hotsauce:dictation-test', { detail: { stage: 'pressed' } }),
      ),
    )
    await wait(700)
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('hotsauce:dictation-test', {
          detail: { stage: 'listening', mic: 'Shure MV7', ms: 68 },
        }),
      ),
    )
    await wait(1100)
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('hotsauce:dictation-test', { detail: { stage: 'released' } }),
      )
      window.dispatchEvent(
        new CustomEvent('hotsauce:dictation-test', { detail: { stage: 'text', ms: 290 } }),
      )
    })
    await ta.fill('Testing right option — fast, clean, and ready to go.')
    await wait(2200)
  },
}

/** Replaces the dev server's "Test transcriber" placeholder with the production Deepgram Nova-3 label. */
async function installDeepgramLabelFix(page) {
  await page.addInitScript(() => {
    const fix = () => {
      if (!document.body) return
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (w.nextNode()) {
        const t = w.currentNode.textContent
        if (t && t.includes('Test transcriber')) {
          w.currentNode.textContent = t.replaceAll('Test transcriber', 'Deepgram Nova-3')
        }
      }
    }
    const start = () => {
      fix()
      new MutationObserver(fix).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
    }
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start)
    else start()
  })
}

/** Stubs the Mac app WKWebView bridges so Dictate's "On this Mac" dashboard, offline model card, and Mac settings render cleanly in headless Chromium. */
async function installDemoMacBridge(page) {
  await page.addInitScript(() => {
    let settings = {
      hotkey: 'rightOption',
      writeOutHotkey: 'rightCommand',
      mode: 'clean',
      modes: ['clean', 'literal', 'voice'],
      edgeGlow: true,
      meetingReminders: true,
      offerCallNotes: true,
      callNotesSupported: true,
      openAtLogin: true,
      showInMenuBar: true,
      menuBarIconHidden: false,
      historyDays: 30,
      microphoneChoice: 'shure-mv7',
      microphonePriority: ['shure-mv7', 'macbook-mic', 'airpods-pro'],
      microphones: [
        { id: 'shure-mv7', name: 'Shure MV7' },
        { id: 'macbook-mic', name: 'MacBook Pro Microphone' },
        { id: 'airpods-pro', name: 'Ada’s AirPods Pro' },
      ],
      permissions: {
        microphone: true,
        accessibility: true,
        location: true,
        notifications: 'on',
      },
      connected: true,
      account: 'ada@example.test',
      screenshots: null,
      quietAudio: 'lower',
      keepMicReady: null,
      mouseButton: 'back',
      needsYouCount: true,
      liveText: 'preview',
    }
    const now = Date.now()
    let records = [
      {
        id: 'd1',
        date: now - 14 * 60_000,
        text: 'Thursday works, I’ll bring the deck, ask Sam about the budget.',
        raw: 'um Thursday works I will bring the deck ask Sam about the budget',
        originalText: null,
        originalCleaned: null,
        app: 'Mail',
        bundle: 'com.apple.mail',
        cleaned: true,
        onDevice: false,
      },
      {
        id: 'd2',
        date: now - 52 * 60_000,
        text: 'Let’s do Wednesday at 2 PM — annual billing works with a clean opt-out after the pilot.',
        raw: 'let us do Tuesday no wait Wednesday at 2 pm annual billing works with a clean opt out after the pilot',
        originalText: null,
        originalCleaned: null,
        app: 'Slack',
        bundle: 'com.tinyspeck.slackmacgap',
        cleaned: true,
        onDevice: false,
      },
      {
        id: 'd3',
        date: now - 3 * 3600_000,
        text: 'Update applySnippets to skip trailing punctuation after URLs and run pnpm test.',
        raw: 'update apply snippets to skip trailing punctuation after URLs and run pnpm test',
        originalText: null,
        originalCleaned: null,
        app: 'Cursor',
        bundle: 'com.todesktop.230313mzl4w4u92',
        cleaned: true,
        onDevice: true,
      },
      {
        id: 'd4',
        date: now - 6 * 3600_000,
        text: 'Sent Rajiv and Dana the Fieldwork pilot summary ahead of kickoff.',
        raw: 'sent Rajeev and Dana the fieldwork pilot summary ahead of kickoff',
        originalText: null,
        originalCleaned: null,
        app: 'Hotsauce',
        bundle: 'dev.hotsauce.dictate',
        cleaned: true,
        onDevice: false,
      },
    ]
    const monthStart = new Date(2026, 11, 1).getTime()
    const levels = [2, 3, 4, 2, 1, 0, 0, 3, 4, 4, 3, 2, 0, 1, 4, 3, 4, 2, 3, 0, 0, 4]
    const days = Array.from({ length: 31 }, (_, i) => ({
      words: i < levels.length ? levels[i] * 320 : 0,
      level: i < levels.length ? levels[i] : 0,
    }))
    window.webkit = {
      messageHandlers: {
        hotsauceMacSettings: {
          async postMessage(msg) {
            if (msg.type === 'hello' || msg.type === 'helloDictations') return { ok: true }
            if (msg.type === 'get') return settings
            if (msg.type === 'set') {
              settings = { ...settings, [msg.key]: msg.value }
              return settings
            }
            if (msg.type === 'dictations') {
              const q = (msg.search || '').toLowerCase()
              const filtered = q
                ? records.filter(
                    (r) =>
                      r.text.toLowerCase().includes(q) || (r.app || '').toLowerCase().includes(q),
                  )
                : records
              return {
                account: 'ada@example.test',
                range: msg.range || 'month',
                stats: {
                  dictations: 312,
                  totalWords: 14820,
                  timeSavedMinutes: 252,
                  averageWPM: 148,
                  topApps: [
                    { name: 'Slack', bundle: 'com.tinyspeck.slackmacgap', words: 5420 },
                    { name: 'Mail', bundle: 'com.apple.mail', words: 4180 },
                    { name: 'Cursor', bundle: 'com.todesktop.230313mzl4w4u92', words: 3110 },
                    { name: 'Hotsauce', bundle: 'dev.hotsauce.dictate', words: 2110 },
                  ],
                },
                month: {
                  start: monthStart,
                  leadingBlanks: 1,
                  days,
                  activeDays: 17,
                },
                total: records.length,
                matched: filtered.length,
                records: filtered,
                icons: {},
              }
            }
            if (msg.type === 'dictation') return { ok: true }
            if (msg.type === 'updateDictation') {
              records = records.map((r) =>
                r.id === msg.id
                  ? {
                      ...r,
                      originalText: r.originalText ?? r.text,
                      originalCleaned: r.originalCleaned ?? r.cleaned,
                      text: msg.text,
                      cleaned: msg.cleaned,
                    }
                  : r,
              )
              return { ok: true }
            }
            return { ok: true }
          },
        },
        hotsauceSpeechModel: {
          async postMessage() {
            return {
              state: 'installed',
              name: 'Cohere Transcribe 2 Nano',
              received: 530_000_000,
              total: 530_000_000,
              error: null,
            }
          },
        },
      },
    }
  })
}

shots.extension.extension = 'apps/extension/dist'
shots.today.gpu = true
shots.today.clock = '2026-12-11T07:50:00-08:00'
