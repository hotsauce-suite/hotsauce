// Only use labels attached to this exact address. A calendar sometimes echoes the email.
export function bestLabel(...labels: (string | null | undefined)[]) {
  const names = labels.map((s) => s?.trim()).filter((s): s is string => !!s && !s.includes('@'))
  return names.find((s) => /\p{L}\S*\s+\p{L}/u.test(s)) ?? names[0] ?? null
}

const mailboxes = new Set(
  'admin alerts app billing bookings bot calendar careers community contact customerservice delivery dev events feedback finance founders general hello help hi hr info inquiries jobs legal mail marketing media me news newsletter no noreply notification notifications office operations orders partnerships payments press privacy recruiting reply reservations sales security service social support team test updates webmaster'.split(
    ' ',
  ),
)

// Suggestions are for display and search only. Never write guesses into shared contact records.
export function suggestName(email: string) {
  const local = email.split('@')[0]?.split('+')[0]?.toLowerCase() ?? ''
  const parts = local.replace(/\d{1,4}$/, '').split(/[._-]/)
  if (parts.length > 4 || parts.some((s) => mailboxes.has(s) || !/^\p{L}[\p{L}’']{0,23}$/u.test(s)))
    return
  if (parts.length === 1 && (parts[0]?.length ?? 0) < 3) return
  if (parts.every((s) => s.length === 1)) return
  return parts.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(' ')
}
