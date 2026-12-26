import { describe, expect, it } from 'vitest'
import type { Principal } from '../auth/index.js'
import { FakeLLM } from '../meetings/llm/fake.js'
import {
  applyFixes,
  applySnippets,
  Dictation,
  modelName,
  skipsCleanup,
  streamCleanupBudgetMs,
  thinPunctuation,
  withHeardAs,
} from './service.js'
import { DictationStore } from './store.js'
import type { DictationTranscriber } from './transcriber.js'

const MEMBER: Principal = {
  userId: 'u1',
  email: 'a@example.test',
  name: 'A',
  handle: 'a',
  isAdmin: false,
}

function dictation(text: string, chatNames?: string[]) {
  const llm = new FakeLLM(() => '<cleaned>Cleaned.</cleaned>')
  const logs: string[] = []
  const transcriber: DictationTranscriber = { transcribe: async () => ({ text, durationMs: 900 }) }
  const service = new Dictation({
    store: new DictationStore(':memory:'),
    transcriber,
    llm,
    model: 'm',
    ...(chatNames ? { chatNames } : {}),
    log: (m) => logs.push(m),
  })
  return { service, llm, logs }
}

const req = {
  audio: new Uint8Array(10),
  mimeType: 'audio/mp4',
  mode: 'clean' as const,
  appName: 'Slack',
}

describe('Dictation', () => {
  it('skips the model for three plain words, keeping the chat style and team spellings', async () => {
    const { service, llm } = dictation('Sounds good, thanks.')
    expect(await service.dictate(MEMBER, req)).toMatchObject({
      text: 'Sounds good, thanks',
      cleaned: false,
      ms: { llm: 0 },
    })
    expect(await service.dictate(MEMBER, { ...req, appName: 'Mail' })).toMatchObject({
      text: 'Sounds good, thanks.',
    })
    expect(llm.calls).toHaveLength(0)
    const spelled = dictation('Ask hotsauce.')
    expect(await spelled.service.dictate(MEMBER, { ...req, appName: 'Notes' })).toMatchObject({
      text: 'Ask Hotsauce.',
    })
  })

  it('pastes a plain dictation of up to 40 words as Deepgram gave it, without the model', async () => {
    const text =
      'Can you check whether the Acme report covers the SSO section and send it to Dana before the review on Wednesday afternoon.'
    const { service, llm } = dictation(text)
    expect(await service.dictate(MEMBER, { ...req, appName: 'Notes' })).toMatchObject({
      text,
      cleaned: false,
      ms: { llm: 0 },
    })
    expect(llm.calls).toHaveLength(0)
  })

  it.each([
    'New paragraph.',
    'Scratch that.',
    'Bullet point milk.',
    'Ship it on Tuesday, no wait, Wednesday.',
    'Um, ship it on Wednesday.',
    'We should ship the the report on Wednesday.',
    'First, ship the report. Second, tell Dana.',
    'Ship it on Tuesday, no, wait, Wednesday.',
    'Ship it Tuesday. Wait, no, Wednesday.',
    'Make that Wednesday.',
    'Ship it Tuesday, or rather Wednesday.',
    'Never mind, Wednesday.',
    'Ship the, the report on Wednesday.',
    'Email dana at hotsauce dot com about it.',
    Array.from({ length: 41 }, (_, i) => `word${i}`).join(' '),
    '我们应该在星期三发布哈文的报告并且在周五之前把试点协议发送给普里亚然后起草招聘计划并在团队频道里分享以便大家提前审阅和补充意见谢谢大家的配合和支持我们下周一再碰头讨论细节',
  ])('still cleans %s', async (text) => {
    const { service, llm } = dictation(text)
    await service.dictate(MEMBER, req)
    expect(llm.calls).toHaveLength(1)
  })

  it('uses a cleanup started before key-up when the transcript is the same, and not otherwise', async () => {
    const long = Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ')
    const { service, llm, logs } = dictation(long)
    const context = { mode: 'clean' as const, appName: 'Slack' }
    const early = service.speculate(MEMBER, long, context)
    expect(early).not.toBeNull()
    const heard = {
      ...context,
      transcript: long,
      durationMs: 9_000,
      asrMs: 80,
      bytes: 288_000,
      via: 'stream' as const,
    }
    expect(await service.finish(MEMBER, heard, early)).toMatchObject({
      text: 'Cleaned.',
      cleaned: true,
    })
    expect(llm.calls).toHaveLength(1)
    expect(logs.at(-1)).toContain('"speculated":true')

    const stale = service.speculate(MEMBER, `${long} more`, context)
    await service.finish(MEMBER, heard, stale)
    expect(llm.calls).toHaveLength(3) // the stale one, then a fresh one for the real transcript
    expect(logs.at(-1)).toContain('"speculated":false')

    expect(service.speculate(MEMBER, 'Ship it on Wednesday.', context)).toBeNull() // plain: no model
    expect(service.speculate(MEMBER, long, { ...context, mode: 'literal' })).toBeNull()
  })

  it('cleans anything longer', async () => {
    const { service, llm } = dictation('um so let us ship it on Wednesday')
    expect(await service.dictate(MEMBER, req)).toMatchObject({ text: 'Cleaned.', cleaned: true })
    expect(llm.calls[0]?.maxTokens).toBeLessThan(100)
  })

  it("styles the organization's own chat like Slack", async () => {
    const team = dictation('um the secret launch code is banana', ['acme chat'])
    await team.service.dictate(MEMBER, { ...req, appName: 'Acme Chat' })
    expect(team.logs[0]).toContain('"style":"chat"')
    const other = dictation('um the secret launch code is banana')
    await other.service.dictate(MEMBER, { ...req, appName: 'Acme Chat' })
    expect(other.logs[0]).toContain('"style":"neutral"')
  })

  it('logs timings and counts, never the text', async () => {
    const { service, logs } = dictation('um the secret launch code is banana')
    await service.dictate(MEMBER, req)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(
      /^dictation \{"audioMs":900,"bytes":10,"asrMs":\d+,"llmMs":\d+,"words":7,"cleaned":true,"skipped":false,"speculated":false,"mode":"clean","style":"chat","via":"upload"\}$/,
    )
    expect(logs[0]).not.toContain('banana')
  })
})

describe('skipsCleanup', () => {
  it('skips plain English of up to 40 words', () => {
    expect(
      skipsCleanup('Can you send Dana the report before the review on Wednesday afternoon?'),
    ).toBe(true)
    expect(skipsCleanup('A sentence that mentions the period of the review.')).toBe(false) // a cue word: cleaned, never wrongly skipped
  })

  it('keeps the old three-word rule for other languages', () => {
    expect(skipsCleanup('Enviamos el informe el miércoles por la tarde')).toBe(false) // a non-ASCII letter
    expect(skipsCleanup('Enviamos el informe el miercoles por la tarde', 'es')).toBe(false)
    expect(skipsCleanup('Gracias, perfecto.', 'es')).toBe(true)
    expect(skipsCleanup('Ship it on Wednesday afternoon please.', 'en-GB')).toBe(true)
  })

  it('finds stutters in any script, with or without a comma', () => {
    expect(skipsCleanup('Über über alles.', 'de')).toBe(false)
    expect(skipsCleanup('Send the the report.')).toBe(false)
    expect(skipsCleanup('Send the report, then the deck.')).toBe(true)
  })
})

describe('modelName', () => {
  it('says model ids the way people do, and leaves others alone', () => {
    expect(modelName('claude-haiku-5-5')).toBe('Claude Haiku 5.5')
    expect(modelName('claude-sonnet-5')).toBe('Claude Sonnet 5')
    expect(modelName('gpt-x')).toBe('gpt-x')
  })
})

describe('the cleanup choice in the stream', () => {
  it('starts no early cleanup for a member on Off', () => {
    const { service } = dictation('um so the the report is due Tuesday no wait Wednesday')
    expect(service.speculate(MEMBER, 'um so the the report', { mode: 'clean' })).not.toBeNull()
    service.store.setCleanupChoice(MEMBER.userId, 'off')
    expect(service.speculate(MEMBER, 'um so the the report', { mode: 'clean' })).toBeNull()
  })
})

describe('thin punctuation (P1-P3)', () => {
  it('sends a short run-on to the cleanup', () => {
    const runOn =
      'I talked to the team yesterday we decided to move the launch to Friday can you update the doc'
    expect(thinPunctuation(runOn)).toBe(true)
    expect(skipsCleanup(runOn)).toBe(false)
    expect(skipsCleanup('Ship it on Wednesday')).toBe(true) // under 8 words: fine without a stop
  })

  it('sends a long unbroken run to the cleanup even with a stop at the end', () => {
    const run = `${Array.from({ length: 26 }, () => 'and').join(' ')}.`
    expect(thinPunctuation(run)).toBe(true)
    expect(skipsCleanup(run)).toBe(false)
  })

  it('doesn’t take a dot in a domain or number for a full stop', () => {
    expect(
      thinPunctuation('email the deck to hotsauce.work and tell them we need it by monday'),
    ).toBe(true)
  })

  it('still skips a short dictation that is punctuated (P2)', () => {
    expect(
      skipsCleanup('I talked to the team. We moved the launch to Friday, so update the doc.'),
    ).toBe(true)
  })

  it('cleans anything over three words the Mac heard itself (P3)', () => {
    expect(skipsCleanup('Sounds good thanks', 'en-US', 'mac')).toBe(true)
    expect(skipsCleanup('Sounds good, see you then.', 'en-US', 'mac')).toBe(false)
  })

  it('sends text the Mac heard to the model', async () => {
    const { service, llm } = dictation('')
    await service.cleanText(MEMBER, { text: 'Sounds good, see you then.', mode: 'clean' })
    expect(llm.calls).toHaveLength(1)
  })

  it('skips the model for plain text heard by the downloaded Mac speech model', async () => {
    const plain = 'Can you send Dana the report before the review on Wednesday afternoon?'
    expect(skipsCleanup(plain, 'en-US', 'mac-model')).toBe(true)
    expect(skipsCleanup('Ship it on Tuesday, no wait, Wednesday.', 'en-US', 'mac-model')).toBe(
      false,
    )
    expect(
      skipsCleanup(
        'I talked to the team yesterday we decided to move the launch to Friday',
        'en-US',
        'mac-model',
      ),
    ).toBe(false)

    const { service, llm } = dictation('')
    expect(
      await service.cleanText(MEMBER, {
        text: 'Sounds good, see you then.',
        mode: 'clean',
        appName: 'Slack',
        source: 'mac-model',
      }),
    ).toMatchObject({ text: 'Sounds good, see you then', cleaned: false, ms: { llm: 0 } })
    expect(llm.calls).toHaveLength(0)
  })
})

describe('also heard as (H3, H4)', () => {
  const fixes = [
    { heard: 'Rajeev', write: 'Rajiv' },
    { heard: 'hot sauce', write: 'Hotsauce' },
  ]

  it('writes each heard spelling as its word: whole words, any capitals, possessives kept', () => {
    expect(applyFixes("rajeev's notes for RAJEEV and Rajeevan", fixes)).toBe(
      "Rajiv's notes for Rajiv and Rajeevan",
    )
    expect(applyFixes('Open hot  sauce dictate', fixes)).toBe('Open Hotsauce dictate')
    expect(applyFixes('nothing here', [])).toBe('nothing here')
  })

  it('prefers the longer spelling and never chains fixes', () => {
    expect(
      applyFixes('ask raj eev and raj', [
        { heard: 'raj', write: 'Raj K' },
        { heard: 'raj eev', write: 'Rajiv' },
        { heard: 'Rajiv', write: 'nope' },
      ]),
    ).toBe('ask Rajiv and Raj K')
  })

  it('names the spellings in the prompt dictionary', () => {
    expect(withHeardAs(['rajiv'], fixes)).toEqual(['rajiv (also heard as Rajeev)'])
    expect(withHeardAs(['Rajiv', 'Clerk'], fixes)).toEqual([
      'Rajiv (also heard as Rajeev)',
      'Clerk',
    ])
  })

  it('fixes every dictation, cleaned or skipped, the member’s spelling first', async () => {
    const { service } = dictation('Tell Rajeev thanks.')
    service.store.setWords(MEMBER.userId, ['Rajiv'])
    service.store.setHeardAs(MEMBER.userId, 'Rajiv', ['Rajeev'])
    service.store.setWords('team', ['Rajeev Team'])
    expect(await service.dictate(MEMBER, req)).toMatchObject({
      text: 'Tell Rajiv thanks',
      cleaned: false,
    })
    expect(await service.dictate(MEMBER, { ...req, mode: 'literal' })).toMatchObject({
      text: 'Tell Rajiv thanks.',
    })
    expect(service.fixes(MEMBER.userId)).toEqual([{ heard: 'Rajeev', write: 'Rajiv' }])
  })

  it('tells the model the spellings', async () => {
    const { service, llm } = dictation('um tell Rajeev thanks')
    service.store.setWords(MEMBER.userId, ['Rajiv'])
    service.store.setHeardAs(MEMBER.userId, 'Rajiv', ['Rajeev'])
    await service.dictate(MEMBER, req)
    expect(JSON.stringify(llm.calls[0])).toContain('Rajiv (also heard as Rajeev)')
  })
})

describe('Write it out (docs/PLAN-write-it-out.md R8)', () => {
  const said = 'thursday works bring the deck ask sam about the budget'
  const voice = { ...req, mode: 'voice' as const }

  it('writes a voice dictation out, with the place from the app and the word list', async () => {
    const { service, llm } = dictation(said)
    const seen: Array<{ points: string; place: string; spellings: string[] }> = []
    service.store.setWords(MEMBER.userId, ['Sam'])
    service.store.setHeardAs(MEMBER.userId, 'Sam', ['Psalm'])
    service.setVoiceWriter(async (_p, points, place, spellings) => {
      seen.push({ points, place, spellings })
      return 'Thursday works!'
    })
    expect(await service.dictate(MEMBER, voice)).toMatchObject({
      text: 'Thursday works!',
      cleaned: true,
    })
    await service.dictate(MEMBER, { ...voice, appName: 'Mail' })
    await service.dictate(MEMBER, { ...voice, appName: 'Notes' })
    expect(seen.map((s) => s.place)).toEqual(['chat', 'email', 'comment'])
    expect(seen[0]?.points).toBe(said)
    expect(seen[0]?.spellings).toContain('Sam (also heard as Psalm)')
    expect(llm.calls).toHaveLength(0)
    // No early cleanup is started for it.
    expect(service.speculate(MEMBER, said, { mode: 'voice' })).toBeNull()
  })

  it('Clean up set to Off still means literal', async () => {
    const { service } = dictation(said)
    let called = false
    service.setVoiceWriter(async () => {
      called = true
      return 'x'
    })
    service.store.setCleanupChoice(MEMBER.userId, 'off')
    expect(await service.dictate(MEMBER, voice)).toMatchObject({ text: said, cleaned: false })
    expect(called).toBe(false)
  })

  it('with no writer (AI off) it is a normal cleanup; a failing writer falls back to it', async () => {
    const off = dictation(said)
    expect(await off.service.dictate(MEMBER, voice)).toMatchObject({ text: 'Cleaned.' })
    const failing = dictation(said)
    failing.service.setVoiceWriter(async () => {
      throw new Error('boom')
    })
    expect(await failing.service.dictate(MEMBER, voice)).toMatchObject({ text: 'Cleaned.' })
    const retry = await failing.service.cleanText(MEMBER, {
      text: said,
      mode: 'voice',
      force: true,
    })
    expect(retry).toMatchObject({ text: said, cleaned: false })
    const edit = { text: said, mode: 'voice' as const, selectedText: 'Keep this safe' }
    for (const { service } of [off, failing]) {
      expect(await service.cleanText(MEMBER, edit)).toMatchObject({ text: said, cleaned: false })
    }
    expect(failing.logs.some((l) => l.includes('write it out failed'))).toBe(true)
  })

  it('a writer that hangs gives the words as heard, with no second model call', async () => {
    const { service, llm, logs } = dictation(said)
    service.setVoiceWriter(() => new Promise<string>(() => {}), 20)
    expect(await service.dictate(MEMBER, voice)).toMatchObject({ text: said, cleaned: false })
    expect(llm.calls).toHaveLength(0)
    expect(logs.some((l) => l.includes('timed out'))).toBe(true)
  })
})

// docs/PLAN-dictate-stalled-server.md, S5: the server answers inside the Mac's wait.
describe('streamCleanupBudgetMs', () => {
  it('leaves room for the flush and the network inside the Mac’s 10 to 25 s wait', () => {
    expect(streamCleanupBudgetMs(5_000)).toBe(6_000)
    expect(streamCleanupBudgetMs(60_000)).toBe(8_000)
    expect(streamCleanupBudgetMs(600_000)).toBe(21_000)
    // Write it out: room for the 12 s writer inside the Mac's 20 s.
    expect(streamCleanupBudgetMs(5_000, 'voice')).toBe(16_000)
    expect(streamCleanupBudgetMs(5_000, 'voice')).toBeGreaterThan(12_000)
    expect(streamCleanupBudgetMs(600_000, 'voice')).toBe(21_000)
    for (const audioMs of [0, 1_000, 30_000, 120_000, 190_000, 600_000]) {
      const macWait = Math.max(10_000, Math.min(25_000, 6_000 + audioMs / 10))
      expect(streamCleanupBudgetMs(audioMs) + 3_000).toBeLessThan(macWait)
    }
  })
})

describe('directToken', () => {
  it('returns a scoped Deepgram grant with the member’s keyterms, refuses device-only, and returns null when unsupported', async () => {
    const store = new DictationStore(':memory:')
    store.setWords(MEMBER.userId, ['Hotsauce'])
    store.setWords('team', ['Haven'])
    const withGrant = new Dictation({
      store,
      transcriber: {
        transcribe: async () => ({ text: '', durationMs: 0 }),
        grantDirectToken: async () => ({ token: 'dg-jwt', expiresIn: 600 }),
      },
      llm: new FakeLLM(() => ''),
      model: 'claude-haiku-5-5',
    })
    const grant = await withGrant.directToken(MEMBER)
    expect(grant).toMatchObject({
      provider: 'deepgram',
      token: 'dg-jwt',
      url: 'wss://api.deepgram.com/v1/listen',
      model: 'nova-3',
      keyterms: ['Hotsauce', 'Haven'],
    })
    expect(Date.parse(grant?.expiresAt ?? '')).toBeGreaterThan(Date.now() + 500_000)

    store.setSpeechChoice(MEMBER.userId, 'device')
    await expect(withGrant.directToken(MEMBER)).rejects.toMatchObject({ code: 'forbidden' })

    store.setSpeechChoice(MEMBER.userId, 'online')
    const noGrant = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM(() => ''),
      model: 'claude-haiku-5-5',
    })
    expect(await noGrant.directToken(MEMBER)).toBeNull()
  })
})

describe('Voice snippets (docs/PLAN-dictate-voice-snippets.md)', () => {
  const list = [
    { trigger: 'my booking link', expansion: 'https://hotsauce.work/book/morgan' },
    { trigger: 'office address', expansion: '123 Main St\nSan Francisco, CA' },
    { trigger: 'my name', expansion: 'Morgan Holland' },
  ]

  it('expands standalone triggers and drops stray ASR period/comma', () => {
    expect(applySnippets('My booking link.', list)).toBe('https://hotsauce.work/book/morgan')
    expect(applySnippets('office  address,', list)).toBe('123 Main St\nSan Francisco, CA')
    expect(applySnippets('My booking link .', list)).toBe('https://hotsauce.work/book/morgan')
    expect(applySnippets('Send it to office address. .env', list)).toBe(
      'Send it to 123 Main St\nSan Francisco, CA .env',
    )
    const punctuated = [
      { trigger: 'inc', expansion: 'Incorporated' },
      { trigger: 'inc.', expansion: 'Inc. (LLC)' },
    ]
    expect(applySnippets('inc.', punctuated)).toBe('Inc. (LLC)')
    expect(applySnippets('nothing here', [])).toBe('nothing here')
  })

  it('expands inline, absorbs stray period only for URLs/multi-line/punctuated expansions, and never chains', () => {
    expect(applySnippets('Grab a time here: my booking link.', list)).toBe(
      'Grab a time here: https://hotsauce.work/book/morgan',
    )
    expect(applySnippets('Send it to office address. Thanks!', list)).toBe(
      'Send it to 123 Main St\nSan Francisco, CA Thanks!',
    )
    expect(applySnippets('Tell them it is from my name.', list)).toBe(
      'Tell them it is from Morgan Holland.',
    )
    const chained = [
      { trigger: 'booking', expansion: 'short' },
      { trigger: 'my booking link', expansion: 'https://hotsauce.work/book/booking' },
    ]
    expect(applySnippets('Use my booking link or booking', chained)).toBe(
      'Use https://hotsauce.work/book/booking or short',
    )
  })

  it('persists snippets in DictationStore with personal winning over team and applies on dictate/cleanText', async () => {
    const store = new DictationStore(':memory:')
    store.setSnippets('team', [
      { trigger: 'booking link', expansion: 'https://team.example/book' },
      { trigger: 'support link', expansion: 'https://team.example/help' },
    ])
    store.setSnippets(MEMBER.userId, [
      { trigger: 'Booking Link', expansion: 'https://morgan.example/book' },
    ])
    expect(() =>
      store.setSnippets(MEMBER.userId, [
        { trigger: 'dup', expansion: 'one' },
        { trigger: 'DUP', expansion: 'two' },
      ]),
    ).toThrow(/already in this snippet list/)

    const service = new Dictation({
      store,
      transcriber: {
        transcribe: async () => ({
          text: 'Use booking link or support link.',
          durationMs: 900,
        }),
      },
      llm: new FakeLLM(() => '<cleaned>Use booking link or support link.</cleaned>'),
      model: 'm',
    })
    // Personal wins on booking link; team applies on support link.
    const res = await service.dictate(MEMBER, { ...req, appName: 'Notes' })
    expect(res.text).toBe('Use https://morgan.example/book or https://team.example/help')

    // Also applies in literal mode and cleanText (on-device text path).
    const lit = await service.cleanText(MEMBER, {
      text: 'Booking link.',
      mode: 'literal',
      appName: 'Notes',
    })
    expect(lit.text).toBe('https://morgan.example/book')
  })
})

describe('Try again overrides (docs/PLAN-dictate-try-again.md)', () => {
  it('runs Careful cleanup and Write it out even when default cleanup is Off without double-counting words', async () => {
    const store = new DictationStore(':memory:')
    store.setCleanupChoice(MEMBER.userId, 'off')
    const models: string[] = []
    const efforts: (string | undefined)[] = []
    const service = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM((req) => {
        models.push(req.model)
        efforts.push(req.effort)
        return '<cleaned>Cleaned carefully.</cleaned>'
      }),
      model: 'fast-model',
      carefulModel: 'careful-model',
    })
    service.setVoiceWriter(async (_p, points, place) => `[${place}] ${points}`)

    const careful = await service.cleanText(MEMBER, {
      text: 'Short note.',
      mode: 'clean',
      cleanup: 'careful',
      force: true,
      appName: 'Notes',
    })
    expect(careful.cleaned).toBe(true)
    expect(careful.text).toBe('Cleaned carefully.')
    expect(models).toEqual(['careful-model'])
    // Careful thinks more than Fast (docs/PLAN-speed-cost-hunt.md requirement 3).
    expect(efforts).toEqual(['medium'])

    const voice = await service.cleanText(MEMBER, {
      text: 'tell alex we ship tomorrow',
      mode: 'voice',
      force: true,
      appName: 'Mail',
    })
    expect(voice.cleaned).toBe(true)
    expect(voice.text).toBe('[email] tell alex we ship tomorrow')

    // Re-running an existing dictation (force: true) never double-counts words in Year in Review.
    expect(store.tallyForYear(new Date().getUTCFullYear())).toEqual([])
  })

  it('bypasses skipsCleanup on short punctuated text and fails clearly when AI or Write it out is unavailable', async () => {
    const store = new DictationStore(':memory:')
    const llmCalls: string[] = []
    const withAi = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM((req) => {
        llmCalls.push(req.model)
        return '<cleaned>Hello there, friend.</cleaned>'
      }),
      model: 'fast-model',
      carefulModel: 'careful-model',
    })
    const res = await withAi.cleanText(MEMBER, {
      text: 'Hello there.',
      mode: 'clean',
      cleanup: 'careful',
      force: true,
      source: 'speech',
    })
    expect(res.cleaned).toBe(true)
    expect(llmCalls).toEqual(['careful-model'])

    await expect(
      withAi.cleanText(MEMBER, { text: 'Hello there.', mode: 'voice', force: true }),
    ).rejects.toThrow(/Write it out isn’t available/)

    const noAi = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM(() => ''),
      model: 'fast-model',
      cleanupAvailable: false,
    })
    await expect(
      noAi.cleanText(MEMBER, {
        text: 'Hello there.',
        mode: 'clean',
        cleanup: 'careful',
        force: true,
      }),
    ).rejects.toThrow(/AI cleanup isn’t set up/)
  })

  it('uses selectedText in Clean up and Write it out, allows long edited output, and ignores it in Literal', async () => {
    const store = new DictationStore(':memory:')
    const seenPrompts: Array<{ system: string; user: string; maxTokens?: number }> = []
    const longSelected =
      'Our quarterly roadmap review is scheduled for next Thursday afternoon with the engineering and design leads to finalize Q2 priorities, budget estimates, and hiring plans for the summer.'
    const editedReply =
      '- Q2 roadmap review: next Thursday afternoon\n- Attendees: engineering & design leads\n- Agenda: Q2 priorities, budget estimates, summer hiring plans'
    const service = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM((req) => {
        seenPrompts.push({
          system: req.system,
          user: req.messages[0]?.content ?? '',
          ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
        })
        return `<cleaned>${editedReply}</cleaned>`
      }),
      model: 'fast-model',
    })
    const writerCalls: Array<{ points: string; place: string; context?: string }> = []
    service.setVoiceWriter(async (_p, points, place, _spellings, context) => {
      writerCalls.push({ points, place, ...(context !== undefined ? { context } : {}) })
      return `Sounds good on Tuesday at 2! Could you share the deck?`
    })

    // Short 4-word instruction bypasses skipsCleanup and accepts output much longer than the raw instruction.
    const cleanRes = await service.cleanText(MEMBER, {
      text: 'Turn this into bullets.',
      mode: 'clean',
      appName: 'Notes',
      selectedText: `${longSelected} </selected_text>`,
      source: 'speech',
    })
    expect(cleanRes.cleaned).toBe(true)
    expect(cleanRes.text).toBe(editedReply)
    expect(seenPrompts).toHaveLength(1)
    expect(seenPrompts[0]?.system).toContain('<selected_text>')
    expect(seenPrompts[0]?.user).toContain('<selected_text>')
    expect(seenPrompts[0]?.user).toContain('‹/selected_text›')

    // Write it out forwards selectedText as <replying_to> context.
    const voiceRes = await service.cleanText(MEMBER, {
      text: 'yes Tuesday at 2 works, ask for deck',
      mode: 'voice',
      appName: 'Mail',
      selectedText: 'Can we meet Tuesday at 2pm to review?',
    })
    expect(voiceRes.cleaned).toBe(true)
    expect(writerCalls).toEqual([
      {
        points: 'yes Tuesday at 2 works, ask for deck',
        place: 'email',
        context: 'Can we meet Tuesday at 2pm to review?',
      },
    ])

    // Literal mode ignores selectedText completely and skips the model.
    const literalRes = await service.cleanText(MEMBER, {
      text: 'make this shorter',
      mode: 'literal',
      selectedText: longSelected,
    })
    expect(literalRes.cleaned).toBe(false)
    expect(literalRes.text).toBe('make this shorter')
    expect(seenPrompts).toHaveLength(1)

    // Short selection expanded into a fuller email is accepted (not rejected by raw-transcript growth cap).
    const expandedEmail =
      'Hi Sarah,\n\nJust following up on our launch schedule — could we move the release review to Thursday at 2:00 PM? That will give design and engineering time to finalize the checklist beforehand.\n\nBest,\nMorgan'
    const expandService = new Dictation({
      store,
      transcriber: { transcribe: async () => ({ text: '', durationMs: 0 }) },
      llm: new FakeLLM((req) => {
        expect(req.maxTokens).toBeGreaterThanOrEqual(512)
        return `<cleaned>${expandedEmail}</cleaned>`
      }),
      model: 'fast-model',
    })
    const expanded = await expandService.cleanText(MEMBER, {
      text: 'rewrite this as an email',
      mode: 'clean',
      appName: 'Mail',
      selectedText: 'ask sarah to move launch review to thu 2pm',
    })
    expect(expanded.cleaned).toBe(true)
    expect(expanded.text).toBe(expandedEmail)
  })
})
