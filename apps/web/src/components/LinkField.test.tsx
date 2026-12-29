import type { LinkSuggestion } from '@hotsauce/format'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mentionsApi } from '../api/mentions'
import { useWikiLinks } from '../hooks/useWikiLinks'
import { LinkField } from './LinkField'
import { placeInText } from './WikiText'

// `[[` in plain text boxes (docs/PLAN-double-bracket-links.md R15).

const spaces = [
  { name: 'team', kind: 'team' },
  { name: 'ada', kind: 'personal' },
]
const session = { notify: vi.fn(), spaces, tree: { knownDocs: () => [] } }
vi.mock('../state/session', () => ({ useSession: () => session }))

const offer = (title: string, space = 'team'): LinkSuggestion => ({
  space,
  path: `docs/${title.toLowerCase().replace(/ /g, '-')}.md`,
  title,
  kind: 'docs',
  target: title,
})
const offers = [offer('Q4 plan'), offer('Q4 plan review'), offer('Diary', 'ada')]

let value = ''
const onBlur = vi.fn()
const onKeyDown = vi.fn()
function Box({ start = '', multiline = false }: { start?: string; multiline?: boolean }) {
  const [text, setText] = useState(start)
  value = text
  const links = useWikiLinks({ space: 'team' })
  return (
    <>
      <LinkField
        value={text}
        onChange={setText}
        links={links}
        multiline={multiline}
        aria-label="Box"
        className="text-sm"
        onBlur={onBlur}
        onKeyDown={(e) => onKeyDown(e.key)}
      />
      {links.dialogs}
    </>
  )
}
const show = (props: Parameters<typeof Box>[0] = {}) => {
  render(<Box {...props} />, { wrapper: MemoryRouter })
  return screen.getByLabelText<HTMLInputElement>('Box')
}
/** In user-event's keyboard language a bracket is typed by doubling it. */
const type = (el: HTMLElement, text: string) =>
  userEvent.type(
    el,
    text.replace(/[[{]/g, (c) => c + c),
  )

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(mentionsApi, 'suggest').mockImplementation(async (q) =>
    offers.filter((o) => o.title.toLowerCase().includes(q.toLowerCase())),
  )
})
afterEach(() => vi.restoreAllMocks())

describe('typing [[ in a text box', () => {
  it('keeps the choice when the page around the box is drawn again', async () => {
    const { rerender } = render(<Box />, { wrapper: MemoryRouter })
    const box = screen.getByLabelText('Box')
    await type(box, '[[q4')
    await screen.findByText('Q4 plan review')
    await userEvent.keyboard('{ArrowDown}')
    const asked = vi.mocked(mentionsApi.suggest).mock.calls.length
    rerender(<Box />)
    await new Promise((r) => setTimeout(r, 150))
    expect(mentionsApi.suggest).toHaveBeenCalledTimes(asked)
    await userEvent.keyboard('{Enter}')
    expect(value).toBe('[[Q4 plan review]]')
  })

  it('offers what matches and writes the one chosen with Enter', async () => {
    const box = show()
    await type(box, 'Read [[q4')
    await screen.findByText('Q4 plan review')
    expect(screen.queryByText('Diary')).toBeNull()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(value).toBe('Read [[Q4 plan review]]')
    expect(onKeyDown).not.toHaveBeenCalledWith('Enter')
    await waitFor(() => expect(box.selectionStart).toBe(value.length))
    expect(box).toHaveFocus()
    expect(screen.queryByTestId('link-picker')).toBeNull()
    await userEvent.keyboard('{Enter}')
    expect(onKeyDown).toHaveBeenCalledWith('Enter')
  })

  it('works on the line the cursor is in', async () => {
    const box = show({ multiline: true, start: 'One\n\nThree' })
    await userEvent.click(box)
    box.setSelectionRange(4, 4)
    await userEvent.keyboard('[[[[plan')
    fireEvent.mouseDown(await screen.findByText('Q4 plan'))
    await waitFor(() => expect(value).toBe('One\n[[Q4 plan]]\nThree'))
  })

  it('never lets Enter through while it is still looking', async () => {
    let answer: (found: LinkSuggestion[]) => void = () => {}
    vi.spyOn(mentionsApi, 'suggest').mockImplementation(() => new Promise((r) => (answer = r)))
    const box = show()
    await type(box, '[[q4')
    await userEvent.keyboard('{Enter}')
    expect(onKeyDown).not.toHaveBeenCalledWith('Enter')
    await waitFor(() => expect(mentionsApi.suggest).toHaveBeenCalled())
    answer([])
    await waitFor(async () => {
      await userEvent.keyboard('{Enter}')
      expect(onKeyDown).toHaveBeenCalledWith('Enter')
    })
  })

  it('closes on Escape and leaves the box alone, until the next link', async () => {
    const box = show()
    await type(box, '[[q')
    await screen.findByTestId('link-picker')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('link-picker')).toBeNull()
    expect(onKeyDown).not.toHaveBeenCalledWith('Escape')
    await userEvent.keyboard('4')
    expect(screen.queryByTestId('link-picker')).toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(onKeyDown).toHaveBeenCalledWith('Escape')
    await type(box, ']] and [[q')
    await screen.findByTestId('link-picker')
  })

  it('offers headings after a #', async () => {
    vi.spyOn(mentionsApi, 'page').mockResolvedValue({
      item: offer('Q4 plan'),
      headings: ['Goals', 'Next steps'],
      excerpt: '',
      cut: false,
    })
    const box = show()
    await type(box, '[[Q4 plan#ne')
    await userEvent.click(await screen.findByText('Next steps'))
    expect(value).toBe('[[Q4 plan#Next steps]]')
  })

  it('asks before a team item links to something personal, without saving meanwhile', async () => {
    const box = show()
    await type(box, '[[dia')
    await screen.findByText('Diary')
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'Link it' }))
    await waitFor(() => expect(value).toBe('[[Diary]]'))
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(box).toHaveFocus()
    expect(onBlur).not.toHaveBeenCalled()
    await userEvent.tab()
    expect(onBlur).toHaveBeenCalledTimes(1)
  })
})

it('draws its links while nobody is typing, and shows the text as written when they are', async () => {
  vi.spyOn(mentionsApi, 'resolve').mockResolvedValue([{ status: 'found', item: offer('Q4 plan') }])
  const box = show({ start: 'Read [[Q4 plan]] first' })
  expect(screen.getByTestId('link-field-text')).toHaveTextContent('Read Q4 plan first')
  expect(await screen.findByRole('link', { name: 'Q4 plan' })).toHaveAttribute(
    'href',
    '/docs/team/docs/q4-plan.md',
  )
  await userEvent.click(box)
  expect(screen.queryByTestId('link-field-text')).toBeNull()
  expect(box).toHaveValue('Read [[Q4 plan]] first')
})

describe('a click on the drawn words', () => {
  it('is that place in the text, and never inside a link', () => {
    const text = 'Send [[docs/q4-plan|Q4 plan]] to Ben'
    const at = (words: string) => placeInText(text, 'Send Q4 plan to Ben'.indexOf(words))
    expect(at('end')).toBe(1)
    expect(at('Q4')).toBe(text.indexOf('[['))
    expect(at('plan')).toBe(text.indexOf(' to Ben'))
    expect(at('to Ben')).toBe(text.indexOf('to Ben'))
    expect(placeInText(text, 999)).toBe(text.length)
    expect(placeInText('plain', 3)).toBe(3)
  })
})
