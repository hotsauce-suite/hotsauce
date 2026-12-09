import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { describePlan, IMPORT_LIMITS, parseWordFile, planImport } from './wordImport'

describe('reading a word list file (docs/PLAN-dictate-polish.md R16, R17)', () => {
  it('reads a Wispr Flow CSV: no header, a word or "misspelling, correction"', () => {
    const csv = 'Hotsauce\nRajeev,Rajiv\n"Haven, Inc.",Haven Inc\n\n'
    expect(parseWordFile('dictionary.csv', csv)).toEqual([
      { word: 'Hotsauce' },
      { word: 'Rajiv', heard: 'Rajeev' },
      { word: 'Haven Inc', heard: 'Haven, Inc.' },
    ])
  })

  it('reads an Aqua Voice JSON export: words and {from, to} replacements', () => {
    const json = JSON.stringify(['Kubernetes', { from: 'cube cuddle', to: 'kubectl' }])
    expect(parseWordFile('aqua.json', json)).toEqual([
      { word: 'Kubernetes' },
      { word: 'kubectl', heard: 'cube cuddle' },
    ])
  })

  it('reads a JSON object that holds the lists, and a plain "heard": "written" map', () => {
    const nested = JSON.stringify({
      words: ['Neon'],
      replacements: [{ original: 'fly io', replacement: 'Fly.io' }],
    })
    expect(parseWordFile('export.json', nested)).toEqual([
      { word: 'Neon' },
      { word: 'Fly.io', heard: 'fly io' },
    ])
    expect(parseWordFile('map.json', '{"rajeev": "Rajiv"}')).toEqual([
      { word: 'Rajiv', heard: 'rajeev' },
    ])
  })

  it('reads a text file: one word per line, # comments, tab-separated replacements', () => {
    const txt = '﻿# my words\nClerk\r\n  Fly.io  \nhot sauce\tHotsauce\n'
    expect(parseWordFile('words.txt', txt)).toEqual([
      { word: 'Clerk' },
      { word: 'Fly.io' },
      { word: 'Hotsauce', heard: 'hot sauce' },
    ])
  })

  it('reads a text file of "heard, written" lines as two columns', () => {
    expect(parseWordFile('fixes.txt', 'teh, the\nRajeev, Rajiv\n')).toEqual([
      { word: 'the', heard: 'teh' },
      { word: 'Rajiv', heard: 'Rajeev' },
    ])
    // A comma on only some lines is part of the word.
    expect(parseWordFile('names.txt', 'Haven, Inc.\nNeon\n')).toEqual([
      { word: 'Haven, Inc.' },
      { word: 'Neon' },
    ])
  })

  it('skips a header row and follows its column names', () => {
    expect(parseWordFile('list.csv', 'Correction,Misspelling\nRajiv,Rajeev\n')).toEqual([
      { word: 'Rajiv', heard: 'Rajeev' },
    ])
    expect(parseWordFile('list.tsv', 'from\tto\nfly io\tFly.io\n')).toEqual([
      { word: 'Fly.io', heard: 'fly io' },
    ])
    expect(parseWordFile('list.csv', 'Word\nNeon\n')).toEqual([{ word: 'Neon' }])
  })

  it('drops a "heard" spelling that is the word itself', () => {
    expect(parseWordFile('a.csv', 'rajiv,Rajiv\n')).toEqual([{ word: 'Rajiv' }])
  })

  it('says so when a file is not a word list', () => {
    expect(() => parseWordFile('a.json', '{not json')).toThrow(/can’t be read/)
    expect(() => parseWordFile('a.json', '{"count": 3}')).toThrow(/no word list/)
  })

  it('never throws on any CSV or text, and every entry has a word', () => {
    fc.assert(
      fc.property(fc.string(), fc.constantFrom('a.csv', 'a.tsv', 'a.txt'), (text, name) => {
        let rows: ReturnType<typeof parseWordFile> = []
        try {
          rows = parseWordFile(name, text)
        } catch (err) {
          // Only a text file that looks like JSON may be refused.
          expect(name).toBe('a.txt')
          expect(String(err)).toMatch(/JSON|word list/)
        }
        for (const r of rows) {
          expect(r.word.trim()).toBe(r.word)
          expect(r.word).not.toBe('')
          if (r.heard) expect(r.heard.toLowerCase()).not.toBe(r.word.toLowerCase())
        }
      }),
    )
  })
})

describe('what an import would change (R18)', () => {
  it('adds new words, keeps the ones already there and adds their spellings', () => {
    const plan = planImport(
      [{ word: 'Rajiv', heard: 'Rajeev' }, { word: 'neon' }, { word: 'Clerk' }, { word: 'Clerk' }],
      ['Neon', 'Rajiv'],
      {},
    )
    expect(plan.add).toEqual(['Clerk'])
    expect(plan.already).toEqual(['Rajiv', 'Neon'])
    expect(plan.heardAs).toEqual({ Rajiv: ['Rajeev'] })
    expect(plan.newHeard).toBe(1)
    expect(describePlan(plan)).toBe('1 new word, 2 already there, 1 “also heard as” spelling')
  })

  it('keeps a word’s spellings and adds to them', () => {
    const plan = planImport([{ word: 'Rajiv', heard: 'Raj eve' }], ['Rajiv'], {
      Rajiv: ['Rajeev'],
    })
    expect(plan.heardAs).toEqual({ Rajiv: ['Rajeev', 'Raj eve'] })
  })

  it('leaves out what the server would refuse, and says why', () => {
    const plan = planImport(
      [
        { word: 'Fly.io', heard: 'Neon' }, // a word on the list
        { word: 'Fly.io', heard: 'Rajeev' }, // written as another word
        { word: 'Fly.io', heard: 'fly io' },
        { word: 'Fly.io', heard: 'FLY IO' }, // the same spelling again
        { word: 'Fly.io', heard: 'fly dot io' },
        { word: 'x'.repeat(61) },
      ],
      ['Neon', 'Rajiv'],
      { Rajiv: ['Rajeev'] },
    )
    expect(plan.add).toEqual(['Fly.io'])
    expect(plan.heardAs).toEqual({ 'Fly.io': ['fly io', 'fly dot io'] })
    expect(plan.skipped.map((s) => s.reason)).toEqual([
      'longer than 60 letters',
      '“Neon” is a word on the list',
      'already written as another word',
    ])
  })

  it('leaves out a word Dictate already writes as another word', () => {
    const plan = planImport([{ word: 'Cube' }], ['Kubernetes'], { Kubernetes: ['cube'] })
    expect(plan.add).toEqual([])
    expect(plan.skipped).toEqual([{ entry: 'Cube', reason: 'written as “Kubernetes” now' }])
  })

  it('stops at the list’s size and a word’s spellings limit', () => {
    const full = Array.from({ length: 199 }, (_, i) => `w${i}`)
    const plan = planImport([{ word: 'A' }, { word: 'B', heard: 'bee' }], full, {})
    expect(plan.add).toEqual(['A'])
    expect(plan.heardAs).toEqual({})
    expect(plan.skipped).toEqual([{ entry: 'B', reason: 'the list holds at most 200 words' }])

    const ten = Array.from({ length: 10 }, (_, i) => `r${i}`)
    const capped = planImport([{ word: 'Rajiv', heard: 'Rajeev' }], ['Rajiv'], { Rajiv: ten })
    expect(capped.heardAs).toEqual({})
    expect(capped.skipped[0]?.reason).toBe('a word has at most 10 other spellings')
  })

  it('never removes a word, never passes the limits, and never gives one spelling two words', () => {
    const word = fc.stringMatching(/^[A-Za-z][A-Za-z .]{0,8}$/).map((s) => s.trim())
    fc.assert(
      fc.property(
        fc.array(fc.record({ word, heard: fc.option(word, { nil: undefined }) }), {
          maxLength: 40,
        }),
        fc.uniqueArray(word, { maxLength: 30, selector: (w) => w.toLowerCase() }),
        (rows, list) => {
          const clean = rows
            .filter((r) => r.word !== '')
            .map((r) => (r.heard ? { word: r.word, heard: r.heard } : { word: r.word }))
          const plan = planImport(clean, list, {})
          const after = [...list, ...plan.add]
          expect(after.length).toBeLessThanOrEqual(IMPORT_LIMITS.maxWords)
          expect(new Set(after.map((w) => w.toLowerCase())).size).toBe(after.length)
          const owners = new Map<string, string>()
          for (const [w, spellings] of Object.entries(plan.heardAs)) {
            expect(after).toContain(w)
            expect(spellings.length).toBeLessThanOrEqual(IMPORT_LIMITS.maxHeardPerWord)
            for (const s of spellings) {
              const k = s.toLowerCase()
              expect(after.map((a) => a.toLowerCase())).not.toContain(k)
              expect(owners.get(k) ?? w).toBe(w)
              owners.set(k, w)
            }
          }
        },
      ),
    )
  })
})
