# Tour video

Scripts that record, narrate and cut the Hotsauce tour video on hotsauce.work. Everything runs headless: no screen takeover, no sound.

The video shows the real web app against its in-browser demo data (`VITE_MOCK_API=1`), with a dev-auth server behind it for the apps the mock doesn't cover (Clips, Whiteboard, Files, Forms).

## Re-shoot it

From the repo root, after `pnpm install && pnpm build`:

The demo data (neutral names, a realistic agent brief and briefing) lives in `apps/web/src/mocks/`, the same data as the live demo at demo.hotsauce.work.

1. Start the server (dev auth, fake AI) and the mock web app:
   ```
   NODE_ENV=development AUTH_MODE=dev HOST_KIND=local PORT=3000 PUBLIC_URL=http://localhost:5191 \
     ALLOWED_EMAIL_DOMAINS=example.test ORG_NAME=Fieldwork DATA_DIR=/tmp/tour-data \
     LOCAL_HOST_DIR=/tmp/tour-data/remotes AUDIO_STORE=local node apps/server/dist/main.js
   cd apps/web && VITE_MOCK_API=1 npx vite --port 5191 --strictPort
   ```
2. Record every shot. Each makes `<shot>.mp4` and a contact sheet:
   `DEMO_FILES=$PWD/scripts/tour-video/demo-files DEMO_CLIP=/tmp/demo-clip scripts/tour-video/run.sh /tmp/tour-shots today docs meetings ask assistant tasks notes checkins clipsRecorder clipsPlayer dictate macSetup feedback boards people files forms booking briefcast links forYou tables`

   The `files` shot uploads the sample files in `demo-files/` into a new folder, so use a fresh `DATA_DIR` or change the folder name in `shots.mjs`.
3. Voice, captions, overlays and the cut (needs `OPENAI_API_KEY`):
   ```
   python3 scripts/tour-video/build.py voice /tmp/tour
   python3 scripts/tour-video/build.py caps  /tmp/tour
   node scripts/tour-video/overlays.mjs /tmp/tour/overlays /tmp/tour/captions.json
   python3 scripts/tour-video/build.py cut   /tmp/tour /tmp/tour-shots
   ```
   This writes `hotsauce-tour.mp4` and one short cut per app.

## The long YouTube cut

`script-long.json` is the longer walkthrough for YouTube (about 6 minutes, one chapter per app); each entry names its own shots. Record its extra shots too (`overview rail slides comments download pdfTools themes breaks extension`; `extension` loads `apps/extension/dist`, so build it first with `HOTSAUCE_URL=http://localhost:5191 pnpm --filter @hotsauce/extension build`; `pdfTools` uses `demo-files/Pilot report.pdf`), plus `dictateMac.mp4`, real footage of Dictate on a Mac. Then run the voice, caps, overlays and cut steps with `TOUR_SCRIPT=script-long.json`.

- **Resolution.** Shots, overlays and cuts are 2560×1440 by default; `TOUR_HEIGHT=1080` makes 1080p. Record and cut at the same height.
- **Voice.** `build.py voice <work> elevenlabs` uses ElevenLabs (`ELEVEN_VOICE` picks the voice); `openai` is the default. `TOUR_ONLY=id,id` re-voices only those chapters.

## Notes

- **The Mac app shot (`macSetup`)** clicks through `mac-setup/index.html`, which shows the app's own drawings of its setup window. Redraw them when the setup window changes: on a Mac, build the app (`swift build -c release` in `apps/dictate-mac`) and run `.build/release/HotsauceDictate --render-previews <dir>`. It draws offscreen, with no windows, sound or permissions. Copy `workspace-empty`, `workspace-found`, `step-signin`, `step-dictate`, `step-permissions` and `step-done` into `mac-setup/`. The installed app only draws them if it is new enough (0.12.12 or later).
- **`DEMO_CLIP`** is a folder holding `composite.mp4` and `thumb.jpg` for the Clips player shot: screen footage (another shot, such as `docs.mp4`) with the camera bubble, made with the server's own `composite()` from `apps/server/dist/clips/media.js`. The face is an AI-generated still with a slow zoompan, so no real person is shown.
- **No matching Playwright browser?** Set `PLAYWRIGHT_CHROMIUM` to a Chromium binary; `rec.mjs`, `explore.mjs` and `overlays.mjs` all use it.
- **Footage longer than the voice** plays at up to 1.75× and may run `SLACK` (3 s) past the voice; past that its end is trimmed.

- **Meetings and Ask need the demo build's data.** The `meetings` shot files a note into the Acme folder, which only the demo seed has: start Vite with `VITE_MOCK_API=1 npx vite --mode demo --port 5191` for it (and `ask`, `assistant`). `rec.mjs` then skips sign-in and hides the "live demo" pill. Every shot films with the winter touches off; `TOUR_SEASONAL=1` keeps them.
- **`script-dec.json`** is the December walkthrough (about 6 minutes in the cloned voice). Record all of its shots against the demo build: `overview today allApps meetings ask docs pptxImport slides tasks notes comments checkins dictateMac dictateSettings macApp extension phoneShortcuts pdfTools sign signPhoto toolsLink clipsRecorder clipsPlayer links forms tables boards people briefcast themes breaks feedback yearInReview`.
- **Drawn Mac and phone scenes.** `dictateMac`, `macApp` and part of `phoneShortcuts` film local pages (`dictate-mac/`, `mac-app/`, `phone/`) drawn from the Mac app's Swift sources (pill, edge glow, menu bar menu, call offer, update notice), so no Mac or permissions are needed. Keep their words in step with the app: the menu, hotkey (right ⌥ by default) and notice text are copied from `apps/dictate-mac/Sources`. `mac-app/today.jpg` is the demo's Today page; retake it when Today changes.
- **The 3D sky.** Headless Chromium draws WebGL in software, so Today shows the flat sky. A shot marked `gpu` (or `TOUR_GPU=1`) reports a Mac GPU so the 3D sky draws. A shot's own `clock` beats `TOUR_CLOCK` (Today films at 4:40 PM, for the low sun).
- **Local addresses never show.** `rec.mjs` rewrites `http://localhost:<port>` in page text to `https://hotsauce.example.com` (Settings → Connections, phone shortcut links).

- Ports busy? Run the server on another `PORT`, start Vite with `API_PROXY_TARGET=http://localhost:<server port>` and another `--port`, and give the scripts `TOUR_BASE=http://localhost:<vite port>`. `TOUR_CLOCK=2026-11-13T07:30:00-08:00` starts the page clock at that time (for Today's "Good morning").

- The Clips player shot needs a clip with real footage. Record one clip (`clipsRecorder` won't save one), then replace its `video.mp4` and transcript under `DATA_DIR`. Use another shot, such as `docs.mp4`, as the footage.
- `script.json` holds the narration. `SHOTS` in `build.py` maps each line to its footage. In the "And more" montage, each shot starts when the voice says its cue word, timed from Whisper word timestamps.
- `explore.mjs` takes screenshots of a few steps, for finding selectors before writing a shot.

- **The website's app windows** use the same shots. Re-encode each for `site/public/video/apps/` with
  `ffmpeg -i <shot>.mp4 -an -vf scale=1280:-2 -c:v libx264 -crf 27 -preset slow -pix_fmt yuv420p -movflags +faststart`,
  plus a poster from the last frame (`-sseof -0.1 -frames:v 1`). Name the file by its `video` in `site/public/apps.json` (the `forYou` shot is `for-you.mp4`).
- **`site/public/apps.json`** is the one list of apps: the landing page's windows (`node site/sync-apps.mjs` rewrites them) and the app's Settings → Hotsauce 101 page both read it, and the app bundles these loops. A new app needs an entry there, a card in `index.html`, and a loop here.
