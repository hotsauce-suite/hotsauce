import type { ComponentPropsWithoutRef } from 'react'

/**
 * The one box every list of rows sits in (docs/PLAN-settings-padding.md, round 2): a rounded
 * card with a line between rows, like Settings' cards. Each row brings its own padding,
 * `listRowPad`, so its text never touches the card's edge. An empty list draws nothing.
 */
// No overflow-hidden: it would clip a dragged task and the keyboard focus ring. The first and
// last rows round their own corners instead, so a row's hover colour stays inside the card.
export const listCardClass =
  'divide-y divide-ash/60 rounded-xl border border-ash bg-paper-raised/40 empty:hidden [&>:first-child]:rounded-t-xl [&>:first-child>a]:rounded-t-xl [&>:last-child]:rounded-b-xl [&>:last-child>a]:rounded-b-xl'

/** The space inside each row, the same in every app. */
export const listRowPad = 'px-4 py-3'

/** A row that is one link: the whole row is the target, and it lights up under the pointer. */
export const listLinkRowClass = `flex flex-wrap items-center gap-x-3 gap-y-1 ${listRowPad} hover:bg-paper-sunk`

export function ListCard({ className = '', ...props }: ComponentPropsWithoutRef<'ul'>) {
  return <ul data-list-card="" className={`${listCardClass} ${className}`} {...props} />
}
