// The release a build was made from (docs/PLAN-reload-after-updates.md R1). The build writes it
// into index.html as <meta name="hotsauce-version"> (vite.config.ts) rather than into a script:
// a version inlined into the code renamed about 100 hashed files on every release, so a release
// with no web change made each device re-download 1.7 MB. index.html is precached together with
// the files it loads, so the tag always matches the code running.

export const VERSION_META = 'hotsauce-version'

/** The version in the page's tag; '' in the dev server, the demo and tests, which have none. */
export function readBuildVersion(doc: Pick<Document, 'querySelector'> | undefined): string {
  return doc?.querySelector<HTMLMetaElement>(`meta[name="${VERSION_META}"]`)?.content ?? ''
}
