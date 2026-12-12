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
): Record<string, unknown> {
  const manifest: Record<string, unknown> = {
    ...built,
    name: productName,
    short_name: productName,
    description: `${productName}: docs, meetings and more for the team.`,
  }
  if (look && /^[a-z]+$/.test(look) && hasLook(look) && Array.isArray(built.icons)) {
    manifest.icons = (built.icons as { src: string }[]).map((icon) => ({
      ...icon,
      src: icon.src.replace(/^\//, `/icons/${look}/`),
    }))
  }
  return manifest
}
