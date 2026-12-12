import { type RefObject, useEffect, useRef } from 'react'

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

export interface FocusTrapOptions {
  /** Whether the trap is currently active (defaults to true). */
  active?: boolean | undefined
  /** Called when Escape is pressed on the topmost dialog. */
  onEscape?: (() => void) | undefined
  /** Optional selector to focus first when opened; defaults to the first interactive element. */
  initialFocus?: string | undefined
}

/**
 * Keeps keyboard focus inside a modal container (`role="dialog" aria-modal="true"`), closes the
 * topmost modal on Escape, and restores focus to the trigger element when it closes.
 */
export function useFocusTrap(
  panel: RefObject<HTMLElement | null>,
  { active = true, onEscape, initialFocus }: FocusTrapOptions = {},
) {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const initialFocusRef = useRef(initialFocus)
  initialFocusRef.current = initialFocus

  useEffect(() => {
    if (!active) return
    const previous = document.activeElement as HTMLElement | null
    const focusable = () =>
      [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [])].filter(
        (el) => !el.closest('[hidden], [inert]') && getComputedStyle(el).display !== 'none',
      )

    const initial = initialFocusRef.current
      ? panel.current?.querySelector<HTMLElement>(initialFocusRef.current)
      : [
          ...(panel.current?.querySelectorAll<HTMLElement>(
            'input, textarea, button:not([data-dialog-close]), [href], [tabindex]:not([tabindex="-1"])',
          ) ?? []),
        ].find((el) => !el.closest('[data-dialog-actions]'))
    ;(initial ?? panel.current)?.focus()

    const onKey = (event: KeyboardEvent) => {
      const open = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (open.length > 0 && open[open.length - 1] !== panel.current) return
      if (event.key === 'Escape') {
        if (event.defaultPrevented || !onEscapeRef.current) return
        onEscapeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const stops = focusable()
      if (stops.length === 0) {
        event.preventDefault()
        panel.current?.focus()
        return
      }
      const firstStop = stops[0]
      const lastStop = stops[stops.length - 1]
      const current = document.activeElement
      if (event.shiftKey && (current === firstStop || current === panel.current)) {
        event.preventDefault()
        lastStop?.focus()
      } else if (!event.shiftKey && current === lastStop) {
        event.preventDefault()
        firstStop?.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [active, panel])
}
