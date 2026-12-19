import {
  expect,
  getSession,
  liveSessionId,
  parseMeetingUrl,
  test,
  transcriptPath,
} from './meetings-fixtures'

// docs/PLAN-record-any-call.md requirement 6: "Any app on this Mac" end to end, with a stand-in
// for the Hotsauce Mac app's bridge. It answers start like the app and sends 100 ms frames of a
// tone on both tracks, as the app does from the mic and the Mac's audio.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const calls: unknown[] = []
    let timer: ReturnType<typeof setInterval> | null = null
    const frame = (() => {
      const bytes = new Uint8Array(3200)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < 1600; i++) {
        view.setInt16(i * 2, Math.round(Math.sin(i / 4) * 8000), true)
      }
      return btoa(String.fromCharCode(...bytes))
    })()
    w.__macCalls = calls
    w.hearthMac = { meetingAudio: 1 }
    w.webkit = {
      messageHandlers: {
        hearthMeetingAudio: {
          postMessage: async (message: { type: string; session?: string }) => {
            calls.push(message)
            if (message.type === 'start') {
              if (timer) clearInterval(timer)
              timer = setInterval(() => {
                window.dispatchEvent(
                  new CustomEvent('hearth-mac-audio', {
                    detail: { session: 'mac-1', type: 'frames', me: frame, them: frame },
                  }),
                )
              }, 100)
              return { ok: true, session: 'mac-1' }
            }
            if (message.type === 'stop' && timer) {
              clearInterval(timer)
              timer = null
            }
            return null
          },
        },
      },
    }
  })
})

test('any app on this Mac: both tracks are transcribed and saved, and the app is told to stop', async ({
  page,
  member,
}) => {
  await page.goto('/meetings/start')
  await page.getByTestId('start-title').fill('Zoom with Acme')
  await page.getByTestId('capture-mac').click()
  await expect(page.getByTestId('audio-check')).toHaveAttribute('data-state', 'ok', {
    timeout: 5_000,
  })
  await page.getByTestId('start-recording').click()
  await page.waitForURL(/\/meetings\/live\/[^/]+$/)
  const id = liveSessionId(page)

  // The live transcript shows the newest line; the server has them all.
  await expect
    .poll(async () => (await getSession(member, id)).segments.map((s) => s.text), {
      timeout: 8_000,
    })
    .toEqual(expect.arrayContaining(['me segment 1', 'them segment 1']))

  await page.getByTestId('stop').click()
  await page.waitForURL((url) => /\/meetings\/[^/]+\/meetings\/.+\.md$/.test(url.pathname), {
    timeout: 10_000,
  })
  const note = parseMeetingUrl(page.url())
  const transcript = await member.api.readFile(note.space, transcriptPath(note.path))
  expect(transcript?.content).toContain('**Me:** me segment 1')
  expect(transcript?.content).toContain('**Them:** them segment 1')

  const calls = await page.evaluate(
    () => (window as unknown as { __macCalls: unknown[] }).__macCalls,
  )
  expect(calls).toContainEqual({ type: 'start' })
  expect(calls).toContainEqual({ type: 'stop', session: 'mac-1' })
})

test('from the call notice, recording starts by itself, and the call ending stops it', async ({
  page,
  member: _member,
}) => {
  await page.goto('/meetings/start?via=mac-call&app=Zoom')
  // Choosing "Take notes" on the notice was the click: no Start press after the sound check.
  await page.waitForURL(/\/meetings\/live\/[^/]+$/, { timeout: 10_000 })

  await expect(page.getByTestId('live-notepad')).toBeVisible()
  await page.clock.install()
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('hearth-mac-audio', { detail: { session: 'mac-1', type: 'call-ended' } }),
    ),
  )
  await expect(page.getByTestId('call-ended')).toContainText('stops taking notes in 30 s')
  await page.clock.runFor(31_000)
  await page.waitForURL((url) => /\/meetings\/[^/]+\/meetings\/.+\.md$/.test(url.pathname), {
    timeout: 10_000,
  })
})

test('mute mic silences only your side, shows the muted banner, and stays visible in the strip', async ({
  page,
  member: _member,
}) => {
  const frames: Array<{ track: number; nonZero: boolean; length: number }> = []
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/ws/meetings/')) return
    ws.on('framesent', ({ payload }) => {
      if (!Buffer.isBuffer(payload) || payload.length <= 1) return
      const track = payload[0]!
      let nonZero = false
      for (let i = 1; i < payload.length; i++) {
        if (payload[i] !== 0) {
          nonZero = true
          break
        }
      }
      frames.push({ track, nonZero, length: payload.length - 1 })
    })
  })

  await page.goto('/meetings/start')
  await page.getByTestId('start-title').fill('Mute check')
  await page.getByTestId('capture-mac').click()
  await expect(page.getByTestId('audio-check')).toHaveAttribute('data-state', 'ok', {
    timeout: 5_000,
  })
  await page.getByTestId('start-recording').click()
  await page.waitForURL(/\/meetings\/live\/[^/]+$/)

  const muteBtn = page.getByTestId('mute-mic')
  await expect(muteBtn).toBeVisible()
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'false')
  // Wait for at least one non-zero `me` frame before muting.
  await expect.poll(() => frames.some((f) => f.track === 0 && f.nonZero)).toBe(true)

  await muteBtn.click()
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('mic-muted-banner')).toContainText(
    'Mic muted — still recording others.',
  )
  // After muting, new `me` frames (track 0) must be all-zero while `them` frames (track 1) keep audio.
  const startIdx = frames.length
  await expect
    .poll(() => {
      const recent = frames.slice(startIdx)
      const silentMe = recent.filter((f) => f.track === 0 && !f.nonZero && f.length === 3200)
      const liveThem = recent.filter((f) => f.track === 1 && f.nonZero && f.length === 3200)
      return silentMe.length >= 2 && liveThem.length >= 2
    })
    .toBe(true)
  expect(frames.slice(startIdx).some((f) => f.track === 0 && f.nonZero)).toBe(false)

  // Navigating away keeps the Mic muted reminder in the top recording strip.
  await page.getByRole('link', { name: 'Docs' }).click()
  await expect(page.getByTestId('strip-mic-muted')).toBeVisible()
  await page.getByTestId('recording-indicator').click()
  await page.waitForURL(/\/meetings\/live\/[^/]+$/)
  await expect(page.getByTestId('mute-mic')).toHaveAttribute('aria-pressed', 'true')

  await page.getByTestId('mute-mic').click()
  await expect(page.getByTestId('mute-mic')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('mic-muted-banner')).toBeHidden()

  // Unmuted: non-zero `me` frames resume, then Stop saves cleanly.
  const unmuteIdx = frames.length
  await expect
    .poll(() => frames.slice(unmuteIdx).some((f) => f.track === 0 && f.nonZero))
    .toBe(true)
  await page.getByTestId('stop').click()
  await page.waitForURL((url) => /\/meetings\/[^/]+\/meetings\/.+\.md$/.test(url.pathname), {
    timeout: 10_000,
  })
})
