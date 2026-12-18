// The install manifest the server sends (main.ts, serveWebApp): the organization's name, and the
// app icon a member picked on this device (docs/PLAN-app-icon.md I5).

/**
 * `built` is the manifest Vite wrote. `look` is the `?icon=` the page asked for; `hasLook` says
 * whether that look's pictures exist. Anything else keeps the standard icons.
 */
export function manifestFor(
  built: Record<string, unknown>,
  productName: string,
  look: string | undefined,
  hasLook: (look: string) => boolean,
  edition: 'full' | 'voice' = 'full',
): Record<string, unknown> {
  const voice = edition === 'voice'
  const manifest: Record<string, unknown> = {
    ...built,
    name: productName,
    short_name: productName,
    description: voice
      ? `${productName}: bot-free meeting notes and dictation.`
      : `${productName}: docs, meetings and more for the team.`,
    ...(voice
      ? {
          start_url: '/meetings?launch=home',
          shortcuts: [
            {
              name: 'Record now',
              short_name: 'Record',
              description: 'Start recording a meeting or ad-hoc note',
              url: '/meetings/start?instant=1',
            },
            {
              name: 'Quick dictate',
              short_name: 'Dictate',
              description: 'Speak and copy clean text',
              url: '/dictate?record=1',
            },
          ],
        }
      : {}),
  }
  const effectiveLook = look ?? (voice && hasLook('voice') ? 'voice' : undefined)
  if (
    effectiveLook &&
    /^[a-z]+$/.test(effectiveLook) &&
    hasLook(effectiveLook) &&
    Array.isArray(built.icons)
  ) {
    manifest.icons = (built.icons as { src: string }[]).map((icon) => ({
      ...icon,
      src: icon.src.replace(/^\//, `/icons/${effectiveLook}/`),
    }))
  }
  return manifest
}
