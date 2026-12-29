// Where a character of a text box is on screen, which the browser doesn't say: a hidden copy of
// the box, with the same text and type, is measured instead.

const COPIED = [
  'boxSizing',
  'width',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontSize',
  'fontFamily',
  'lineHeight',
  'letterSpacing',
  'wordSpacing',
  'textIndent',
  'textTransform',
  'tabSize',
] as const

export interface CaretPlace {
  left: number
  top: number
  bottom: number
}

/** The line holding the character at `index`, in window coordinates, kept inside the box. */
export function caretPlace(el: HTMLInputElement | HTMLTextAreaElement, index: number): CaretPlace {
  const box = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  const copy = document.createElement('div')
  for (const key of COPIED) copy.style[key] = style[key]
  Object.assign(copy.style, {
    position: 'absolute',
    top: '0',
    left: '-9999px',
    height: 'auto',
    visibility: 'hidden',
    borderStyle: 'solid',
    overflowWrap: 'break-word',
    whiteSpace: el instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre',
  })
  copy.textContent = el.value.slice(0, index)
  const mark = document.createElement('span')
  mark.textContent = '\u200b'
  copy.append(mark)
  document.body.append(copy)
  const line = mark.offsetHeight
  const x = mark.offsetLeft - el.scrollLeft
  const y = mark.offsetTop - el.scrollTop
  copy.remove()
  if (el instanceof HTMLInputElement) {
    return { left: within(box.left + x, box.left, box.right), top: box.top, bottom: box.bottom }
  }
  const top = within(box.top + y, box.top, box.bottom - line)
  return { left: within(box.left + x, box.left, box.right), top, bottom: top + line }
}

const within = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))
