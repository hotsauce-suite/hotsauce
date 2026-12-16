import { useEffect } from 'react'
import { product } from '../../brand/product'
import { BreaksSettings } from '../../breaks/BreaksSettings'

/** `/settings/breaks`: screen-break reminders, synced across every device. */
export default function BreaksSettingsPage() {
  useEffect(() => {
    document.title = `Breaks · Settings · ${product()}`
  }, [])
  return (
    <div data-testid="settings-breaks-page">
      <BreaksSettings standalone />
    </div>
  )
}
