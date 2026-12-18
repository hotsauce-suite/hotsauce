# Send (tracked deck links)

Learnings from building Send slice 1 (`apps/server/src/send/`, `apps/web/src/apps/send/`,
docs/PLAN-send.md), 2026-12-18.

- **A new app is registered in more places than the web registry.** Local gates passed but CI's
  unit job caught two misses. The full list for a new app: `apps/web/src/apps/registry.ts`,
  `groups.ts` (+ its test), `Icon.tsx`, `CommandK.tsx`, `keyboard/catalog.ts`, `router.tsx`,
  `docs/ui-guide/<app>.md` + `order.json` (then refresh `guide.generated.ts`), `docs/STATUS.md`,
  `docs/ARCHITECTURE.md`, `e2e/consistency.spec.ts`, the Mac Go menu in
  `apps/dictate-mac/Sources/DictateCore/Brand.swift` `railShortcuts` (checked by
  `macRail.test.ts`), the Hotsauce 101 card in `site/public/apps.json`, the matching card in
  `site/public/index.html` (then run `node site/sync-apps.mjs`, checked by `site/apps.test.js`),
  the matching order in `apps/web/src/guide/guideNames.ts`, and a loop + poster at
  `site/public/video/apps/<id>.{mp4,jpg}` (checked by `appGuide.test.ts`). Run `pnpm test:unit`,
  not only the files you touched.
- **Touching `Brand.swift` ships a Mac build.** Any change under `apps/dictate-mac/` makes the
  release build and publish the Mac app too; that is expected for a new app in the Go menu.
- **A quick loop without the full tour pipeline.** Start the mock web app
  (`VITE_MOCK_API=1 npx vite --port 5191` in apps/web), sign in on the dev form with an
  `@example.test` address, record with Playwright's `recordVideo` at 1280×720, then trim the
  sign-in off and encode with ffmpeg (`-c:v libx264 -crf 30 -movflags +faststart -an`); the poster
  is one frame (`-frames:v 1`). ffmpeg isn't preinstalled on the cloud VM: `sudo apt-get install
  ffmpeg`. The seasonal lights and snow show up in December recordings.
- **Public viewer routes need two middleware exceptions.** `/api/send-view/*` skips sign-in, and the
  upload route skips the 12 MB body cap; everything else under `/api/send` stays private to the
  owner. Passcodes are hashed with scrypt through the crypto helper, because Biome forbids
  `node:crypto` outside `apps/server/src/crypto`.
