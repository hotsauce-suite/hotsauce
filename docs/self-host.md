# Run Hotsauce for your organization

Hotsauce is one small server: a Node process, a folder of git repositories and a SQLite index on one disk. It needs about 1 GB of memory.

**Its address:** give it `hotsauce.` on your company's domain, like `https://hotsauce.acme.com`: one DNS record, and your team knows it's yours. Any other address works too. Three ways to run it, below.

**Have an agent do it.** [hotsauce.work/install.md](https://hotsauce.work/install.md) is the same install as a step-by-step guide written for coding agents: it covers all three hosts, marks the steps only a person can do (sign-ups, payment, sign-in keys, DNS) and ends with checks that prove it worked. Give an agent this prompt:

```text
Install Hotsauce for my company by following https://hotsauce.work/install.md. Ask me before anything that needs my accounts, payment or DNS.
```

The guide lives in this repository at `site/public/install.md`; change it with the install it describes. After every release the **Install test** workflow (`.github/workflows/install-test.yml`) installs Hotsauce from scratch with `install.sh`, and again with a Claude agent given only that prompt. A third install, on a test Cloudflare account, is paused and runs only by hand.

## Fly.io (about $6 a month)

1. Install [flyctl](https://fly.io/docs/flyctl/install/) and sign in with `fly auth login`.
2. From a clone of this repository:

   ```sh
   pnpm install
   scripts/deploy-fly.sh acme-office            # your app name; optional region, default ewr
   ```

   It creates the app and a 3 GB volume, generates the encryption and push keys as Fly secrets, deploys, and prints your setup link. To give it your company's address, set `PUBLIC_URL=https://hotsauce.acme.com` before running it, then run `fly certs add hotsauce.acme.com --app acme-office` and add the DNS record it prints.
3. Open the setup link and follow the wizard.

## Cloudflare (about $13–15 a month, always on)

Hotsauce runs in a [Cloudflare Container](https://developers.cloudflare.com/containers/): the same Docker image, started by a small Worker (`apps/cloudflare/`, configured by the root `wrangler.jsonc`). Containers need the [Workers Paid plan](https://dash.cloudflare.com/?to=/:account/workers/plans) ($5 a month); the container itself adds about $8–10 for a small team.

A container's disk is wiped whenever it restarts, so on Cloudflare:

- Repositories live in a **GitHub organization** (the server clones them again when it starts).
- Clips videos and kept meeting audio go in **R2**.
- Everything else that can't be rebuilt (settings, encrypted keys, sign-in tokens, push subscriptions, Clips and Dictate records) is kept in the Worker's R2 bucket under `state/` by the server's state mirror, pushed every 15 seconds and when the server stops. Search rebuilds from git.

Steps:

1. Click **Deploy to Cloudflare** in the README. Cloudflare copies Hotsauce to your GitHub, asks for a Worker name, an R2 bucket, a **setup password** (`HOTSAUCE_SETUP_TOKEN`, at least 12 characters) and a **master key** (`HOTSAUCE_MASTER_KEY`, a long random string you keep somewhere safe), then builds and deploys. The first build takes several minutes.
2. Open `https://<worker>.<account>.workers.dev/setup` and paste your setup password. The first visit starts the server, which takes a minute or two.
3. In the wizard's **Files and audio** step, give it a GitHub organization and token, and R2 keys for video (the bucket the button made is fine).

From then on, every push to your copy's main branch deploys again (Workers Builds). The container stays on; a cron trigger restarts it within five minutes if it stops. To let it sleep when nobody uses it (cheaper; the first visit afterwards waits for it to start), add `HOTSAUCE_SLEEP=true` to the Worker as a secret. To use your own domain, add it to the Worker under **Settings → Domains & Routes** and set `PUBLIC_URL=https://hotsauce.acme.com` as a **secret** (a plain variable set in the dashboard is removed by the next deploy).

Known limits: a meeting that is recording when the container restarts keeps its transcript but not the audio recorded so far. The Chrome extension offered for download carries your server's address (`PUBLIC_URL`) and name.

## Docker on your own server

The quickest way, on any Linux server with Docker and the Compose plugin:

```sh
curl -fsSL https://hotsauce.work/install.sh | sudo sh                                     # http://<server>:3000
curl -fsSL https://hotsauce.work/install.sh | sudo HOTSAUCE_DOMAIN=hotsauce.acme.com sh   # with HTTPS
```

Settings go after `sudo`, which drops any written before it. It writes `compose.yml` to `/opt/hotsauce` (`HOTSAUCE_DIR` changes it), runs the newest release, adds Caddy in front for HTTPS when given a domain whose DNS points at the server (ports 80 and 443 open), checks HTTPS works, and prints the setup link. Without a domain it uses the server's first IP address; set `HOTSAUCE_URL=http://<public address>:3000` when that's a private one. Running it again with no settings updates to the newest release and keeps the domain and your data (`HOTSAUCE_DOMAIN=none` removes the domain). The script is `site/public/install.sh` in this repository.

Or by hand, from a clone:

```sh
cd deploy
PUBLIC_URL=https://hotsauce.acme.com docker compose up -d
docker compose logs hotsauce | grep setup
```

Put it behind a reverse proxy that terminates HTTPS and passes WebSockets through (Caddy does both with `reverse_proxy localhost:3000`). The proxy needn't compress the web app's files: the server sends them already compressed (Brotli, or gzip for the app's own scripts to a browser without Brotli), made when the image is built. API responses still go out uncompressed, so a proxy that compresses (Caddy's `encode`) still helps there. Sign's audit trail records each signer's address from the last `X-Forwarded-For` entry, the one your proxy adds (Caddy does this, and so does nginx with `$proxy_add_x_forwarded_for`); a signer who reaches the server directly, with no proxy in between, is recorded by their connection's address. Back up the `hotsauce-data` volume. It holds Sign's seal key too (`sign/seal.json`), which the server makes the first time someone signs a PDF. For Sign to email signing links and the finished copies, set `RESEND_API_KEY` (a free [Resend](https://resend.com) key with a verified domain) and `MAIL_FROM` (an address on that domain, like `sign@mail.example.com`); without them, Send shows each link for the sender to copy.

## Staying up to date

Every release is also a ready-made image, `ghcr.io/hotsauce-suite/hotsauce:<version>` (and `:latest`), which holds nothing specific to one organization: everything is read when the server starts. Docker hosts can run it as it is, and `/api/health` reports the version running. On Fly.io with a `FLY_API_TOKEN`, **Settings → Data and updates** installs each new release within about an hour (never while a meeting is being recorded), using the exact image that release recorded rather than whatever its tag points at, and rolls back if the new version fails its health check; turn automatic updates off to update only when you press **Update** (`docs/PLAN-releases-and-updates.md`). Windows people already have open notice the new release and reload into it at a quiet moment, never while they're recording, typing or have something unsaved (`docs/PLAN-reload-after-updates.md`).

Copies made from the repository keep working as below. Hotsauce's releases are tagged `vX.Y.Z`, and `HOTSAUCE_VERSION` in your copy says which one it has. The **Update Hotsauce** workflow (`.github/workflows/update-hotsauce.yml`) runs every Monday and from the Actions tab: it applies what changed between your release and the newest one, keeping your own edits, and opens a pull request. Merging it deploys:

- **Cloudflare:** Workers Builds deploys every push to main.
- **Fly:** add the repository secret `FLY_API_TOKEN` (from `fly tokens create deploy`) and the variable `FLY_APP` with your app's name, and the **Deploy to Fly** workflow deploys every push to main.

If a release changes lines you changed too, it opens an issue instead of a pull request. Two things to do once in a new copy:

1. A copy made by the Deploy button has no `.github` folder: add `update-hotsauce.yml` (and `deploy-fly.yml` on Fly) from Hotsauce's repository.
2. In your repository's **Settings → Actions → General**, tick "Allow GitHub Actions to create and approve pull requests".

## Profile photos from sign-in

Until a member adds a photo of their own, Hotsauce uses the picture on their sign-in account (their Google picture). The server fetches a small copy from Clerk's image host (`img.clerk.com`) over https and keeps it in `account.sqlite` with the rest of the member's settings; allow that host if your server's outbound traffic is restricted. A member who removes that picture keeps their initials.

## Brand fonts in downloaded docs

A doc downloaded as Word or PDF carries the brand's fonts. Browsers only get WOFF2 files, which Word can't embed, so the server fetches each font once as TrueType from Google Fonts (`fonts.googleapis.com` and `fonts.gstatic.com`) and keeps it in memory. Allow those hosts if your server's outbound traffic is restricted; without them the files fall back to standard fonts.

## Moving sign-in to another Clerk application

You can change the Clerk application your server uses at any time, for example from a development instance to a production one on your own domain. Clerk gives everyone a new account id in the new application, but Hotsauce knows each member by their verified email, so their clips, conversations, tokens, connected apps and settings stay theirs. Nothing needs migrating.

1. Stay on a recent version for at least one start before the move, so every existing account is on record. The log says `sign-in: N members on record` at startup.
2. Set the new application's `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` (environment, or Settings → Organization) and restart.
3. Everyone signs in once more. Until a member does, their access tokens, connected AI tools and Mac app answer "Sign in again" and then carry on by themselves.

To go back, set the old two keys again. The record is `identities/identities.json` in the data directory and is part of every backup.

## Moving to a new address

Admins move an instance from **Settings → Organization → Workspace → Address**. Type the new address and press **Check**: the server checks each step live and shows what to do next, with a copy button for every value. Step by step: [Move to a new address](https://hotsauce.work/help/change-address).

1. **DNS and certificate.** Point the new name at the server and add it to your host (on Fly: `fly certs add office.acme.io`). The check calls the new address and only goes green when it reaches this same server (`/api/org/address-probe` answers with this instance's id).
2. **Google and Turnstile.** If you use your own Google OAuth client in Clerk, add `https://clerk.<new host>/v1/oauth_callback` to its redirect URIs. If Turnstile is on, add the new host to its widget. The page shows both values.
3. **Switch.** With a Clerk development instance, press **Switch to the new address**. With a production instance, press **Switch when Clerk moves** first, then change the domain in the Clerk dashboard (Domains → Danger zone → Change domain; pick the same primary or secondary setup you had) and add the DNS records it lists, unproxied. Clerk signs everyone out at that moment, admins included, which is why the server watches instead: it checks the Frontend API of the new key (`https://clerk.<new host>/v1/environment`, or the host inside a key you pasted) every ten seconds and switches by itself as soon as Clerk calls the new address home (it gives up after two hours). Never change Clerk's domain before arming the switch: the old key stops working the moment you confirm, and nobody can sign in to finish. Before arming, the server also checks it could start with the move, and refuses to switch now while Clerk doesn't answer at the new address.
4. Everyone signs in once more. Their data, tokens and settings stay theirs.

The switch saves the move on the volume and restarts. It needs no rebuild and no redeploy:

- **The address wins over the environment.** A move made in Settings overrides `PUBLIC_URL`, `LEGACY_HOSTS` (both lists together) and `CLERK_PUBLISHABLE_KEY`, and nothing else. Settings says so next to the address. To hand the address back to your environment, set it there and add `HOTSAUCE_IGNORE_ADDRESS_MOVE=true` (or remove `addressMove` from `org/settings.json` on the volume). That is also the way out if a move ever leaves you unable to sign in.
- **The Clerk key is worked out for you.** A production publishable key is `pk_live_` plus base64 of `<Frontend API host>$`, so when yours is `clerk.<current host>`, the new one is `clerk.<new host>`. If your Frontend API lives elsewhere (on the apex domain, say), paste the key Clerk shows.
- **The old address keeps working.** Pages there forward to the new one; its API, WebSockets, MCP and downloads keep answering, so older Mac apps and browser extensions keep working, and the Mac app switches to the new address by itself. Remove an old address under Address when nobody uses it (ones set in `LEGACY_HOSTS` are removed there).
- **Backups stay in one folder.** The folder under `backups/` is named after the address the first time a backup runs, then kept (`org/backup-folder` on the volume), so a move doesn't start a new one. `BACKUP_FOLDER` sets it yourself. Instances that moved before this kept their older backups under the old name; `restore --from <old host>` reads them, and on a fresh volume `restore` needs `--from` (or `BACKUP_FOLDER`) to find the right folder.
- **AI tools connected by signing in must be added again** with `https://<new host>/mcp`. The old host's OAuth metadata names the new resource (RFC 9728), so a client set up with the old `/mcp` address refuses to sign in there (Ember: "describes is for another address than its own"), and refreshing a token for the old resource is refused. Tools using a personal token from Settings → Connections keep working through the old address.
- Point uptime monitors at the new address.

To do it all by hand instead: steps 1 and 2, then change Clerk's domain, set `PUBLIC_URL=https://office.acme.io`, add the old host to `LEGACY_HOSTS`, set the new `CLERK_PUBLISHABLE_KEY`, and restart.

## Backups

With a storage bucket set up (Cloudflare R2 or any S3-compatible one), the server backs up its data volume to that bucket every night and keeps 14 daily and 8 weekly copies. **Settings → Data and updates** shows the last one and has a **Back up now** button.

To hear about a broken backup, point any uptime monitor (Better Stack, UptimeRobot, Healthchecks) at `https://<your address>/api/health/backup`. It answers 200 while backups are working and 503 when the newest one failed or none has worked for 26 hours. It never says why; the reason is in Settings and the server log.

## Keys

Two keys protect what the server keeps. Store both in a password manager the day you set them: neither can be recovered, and nothing else opens what they lock.

- **`HOTSAUCE_MASTER_KEY`** seals the keys saved in Settings, the Sign seal key, the push key and Briefcast feed links. Without it the server makes `org/master.key` on its volume, which works but sits beside what it seals and travels inside every backup. Set it as a host secret (the Fly deploy script does) and keep a copy: a backup restored onto a new server needs the same master key, or those keys must be entered again and Sign makes a new seal.
- **`HOTSAUCE_BACKUP_KEY`** encrypts each nightly backup before it leaves the server (AES-256-GCM, uploaded as `.tar.gz.enc`). Use a long random value, for example `openssl rand -base64 32`. **Lose it and every backup made with it is unreadable.** Without it backups upload unencrypted and rely on the bucket's own protection. Backups made before you set it stay readable; restore picks the right way by itself (`node apps/server/dist/cli/restore.js latest` in the image, `pnpm --filter @hotsauce/server restore latest` from source).

Set them where your host keeps secrets: `fly secrets set` on Fly.io, the Worker's secrets on Cloudflare, or the `.env` beside `compose.yml` with Docker (the bundled `deploy/docker-compose.yml` passes all four variables through; with the one-line installer, put them in `keys.env` beside its `compose.yml`, which the installer reads but never rewrites).

To change either key, keep the old one working for a while:

1. Master key: set the new value as `HOTSAUCE_MASTER_KEY` and the old one in `HOTSAUCE_PREVIOUS_MASTER_KEYS` (comma-separated for several), then restart. At startup the server seals everything again under the new key. When the log says `All sealed keys are under the current master key`, remove the old one from the environment, but keep it in your password manager until the last backup made before the change has aged out (about two months): restoring an older backup needs it back in `HOTSAUCE_PREVIOUS_MASTER_KEYS`.
2. Backup key: set the new value as `HOTSAUCE_BACKUP_KEY` and the old one in `HOTSAUCE_BACKUP_PREVIOUS_KEYS`. New backups use the new key. Keep the old one listed (and saved) until the last backup made with it has aged out, about two months with the default 14 daily and 8 weekly copies.

## The setup wizard

The link works only while the instance is new. It walks you through:

1. **Organization**: your name, the workspace name your team sees, the email domains that may sign in, and the admins.
2. **Brand**: logo, icon, colors, fonts and default look, with a live preview. Optional.
3. **Sign-in**: a free [Clerk](https://clerk.com) application with Google turned on. Paste its two keys.
4. **AI and transcription**: your own [Anthropic](https://console.anthropic.com/settings/keys) and [Deepgram](https://console.deepgram.com/) keys, each with a Test button. Optional; without them Docs works fully and the AI features say they need a key.
5. **Files and audio**: repositories on the server's disk, or in a GitHub organization; Clips videos and kept meeting audio on the server's disk, or in a Cloudflare R2 bucket if you want more room.
6. **Review and launch**: the server restarts with your settings and you sign in.

Admins change any of it later in **Settings**, under **Organization**. Keys are stored encrypted on the volume and are never shown again.

Each member's own **Settings** has four pages: **General** (their account and Sign out, notifications, keyboard, weather), **Appearance** (light, dark, or a theme of their own), **Connections** (calendars and AI tool tokens) and **Apps** (the Mac app, the web app and the Chrome extension). **Notifications** is one switch per device for everything it pushes (meeting and task reminders, check-in questions and the daily briefing), with a **Send test notification** button to check it works. Push needs no setup: the server makes its own push keys on first start (or uses `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` if you set them). On iPhone and iPad, notifications work only after the app is added to the Home Screen. In the Mac app, the section shows macOS’s own notification setting for the app and a button to open it.

## Configuring by environment instead

Every setting can also come from the environment, which always wins over the wizard. That suits infrastructure-as-code. The variables are in `apps/server/src/config.ts`; the ones the wizard covers are `ORG_NAME`, `PRODUCT_NAME`, `ALLOWED_EMAIL_DOMAINS`, `ADMIN_EMAILS`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY`, `HOST_KIND`, `GITHUB_ORG`, `GITHUB_TOKEN`, `WEBHOOK_SECRET`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `KEEP_AUDIO` and `CHAT_URL`. With `CLERK_SECRET_KEY` set, the wizard never appears. Chat rooms read for context are read every `CHAT_READ_INTERVAL_MS` (default 300000, 0 turns reading off) and their threads re-read for `CHAT_THREAD_DAYS` days (default 7): threads of messages under 2 hours old on every pass, under a day old hourly, older ones every 6 hours, so a late reply (or an edit to one) can take up to an hour to show in search and Ask on a message over 2 hours old, and up to 6 hours on one over a day old.

Other optional environment variables:

- **Spoken Briefcast:** `OPENAI_API_KEY` turns on OpenAI text-to-speech (`TTS_PROVIDER=openai`, with optional `TTS_MODEL` and `TTS_VOICE`).
- **Public booking links:** `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` enable Cloudflare Turnstile's robot check; in production, booking pages require both before taking bookings.
- **How long kept meeting audio lasts:** `MEETING_AUDIO_RETENTION_DAYS` (default `90`). Once a day the server deletes kept meeting and voice-note audio more than that many days after it was recorded or uploaded, a batch at a time, and logs how many it removed (and any it skipped). The meeting note, its transcript and the audio's pointer in git stay; the note says "Audio was removed after 90 days" once the job has really deleted it. **First run:** nothing is deleted for 14 days after the job first runs on your server (about five minutes after you start this version). Meanwhile, recordings already past the limit say "Audio will be removed on <date>" with working download links, so people can save what they want. If the server moved from local storage to R2, audio still on the volume (`kept-audio/`) is deleted from there. `0` keeps audio forever. Only kept meeting audio is touched: Clips, Files, Briefcast episodes and backups in the same bucket are not. **Backups:** with `AUDIO_STORE=local` the audio lives on the volume (`kept-audio/`), so it is in the nightly backups and stays in older ones until they age out (about two months with the default 14 daily and 8 weekly copies); restoring one of those brings the audio back until the next daily pass removes it again. Audio in R2 or S3 is not part of the volume backup, so it is gone once deleted.
- **S3-compatible storage:** instead of Cloudflare R2 (`R2_*`), you can point `AUDIO_STORE` (`r2`, `s3`, `local`, or `none`) at any S3-compatible bucket using `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and optional `S3_REGION` (default `auto`).
- **Search by meaning:** on by default. A small open model (bge-small-en-v1.5, MIT licence, about 35 MB, English) runs on the server itself, so no key is needed and no text leaves the server. The Docker image carries it (`MODELS_DIR=/app/models`); a server run from source downloads it once from Hugging Face into `DATA_DIR/models/`, checking each file's SHA-256. After a start it reads every searchable file in the background (a few minutes for thousands of files; on a one- or two-core machine it deliberately takes much longer, using at most about 4% or 20% of the CPU so a shared-CPU host never throttles the server; word search works throughout) and then only what changes; `/api/health` shows `search.meaning` and how many passages are still waiting. It uses about 150 MB more memory. `SEMANTIC_SEARCH=off` turns it off. On Cloudflare the index lives on temporary disk, so it reads everything again after each container start.
- **Per-feature Claude models:** `SLIDES_MODEL` (drafting slide decks from docs) and `THEMES_MODEL` (generating custom themes from a prompt) default to `claude-sonnet-5-5` and can be overridden independently.

The assistant (Ask, ⌘J) uses the Anthropic key and needs nothing else. Its model and monthly limit per member are set in Settings → AI, or by environment: `ASSISTANT_MODEL` (default `claude-sonnet-5-5`; `claude-opus-5-5` for harder questions) and `ASSISTANT_MONTHLY_LIMIT_USD` (an estimated dollar amount per member per month; empty or `0` for no limit). Conversations are kept in `assistant.sqlite` in the data directory, private to each member, and backed up with the rest of the server's data. If the Anthropic account reaches its own spending limit, anything you ask AI for directly (Enhance, Ask, Live assist, research, summaries) says **AI spending limit reached** and when it resets, and background help, such as dictation cleanup and link tags, carries on without AI; raise it at [platform.claude.com/settings/limits](https://platform.claude.com/settings/limits). Recording, transcripts and everything already saved keep working.

Send feedback (members report bugs and ideas from the app) is configured only by environment: `FEEDBACK_REPO` (`owner/name` of the GitHub repository that receives the issues) and the secret `FEEDBACK_GITHUB_TOKEN` (a fine-grained token with Issues read/write and Contents read/write on that repository and nothing else). Without both, the feature is hidden. Contents is for screenshots: members can attach up to three pictures (the page they were on, or their own), which are saved in the repository under `screenshots/<year-month>/` on its default branch, in commits marked `[skip ci]`, and shown in the issue. Without Contents permission feedback still files, with a note that its screenshots couldn't be saved. When a model key is set, each new item is checked against open feedback with `FEEDBACK_MODEL`: a likely repeat gets the `possible duplicate` label and a comment linking the earlier item, which gets an "Also reported by" comment. Nothing is closed; the team decides. The repository should be private: anyone who can read it can see the screenshots. To get the project board, add the same kind of token, plus Projects read/write on the organization, as the Actions secret `FEEDBACK_PROJECT_TOKEN` and run the "Feedback board" workflow once with mode `setup`. The workflow runs on the issues' own events, so when `FEEDBACK_REPO` is not the code repository, copy `.github/workflows/feedback-board.yml` and `.github/scripts/feedback-board.mjs` into it and put the secret there. The API can't create board views, so then open the new "Feedback" project, switch its view to Board layout and set Column by to "Feedback status". Every signed-in member sees everyone's feedback under the form (each item's title, sender's name and status), and only the sender sees and answers the team's question; which items are theirs is keyed by `WEBHOOK_SECRET`, so changing it makes earlier items look like someone else's (the issues stay). Set `FEEDBACK_BOARD_URL` (an `https://` address, such as the project board) to show an **Open the feedback board** link on the Send feedback page; every member sees it, so use an address they can open. `docs/feedback-routine.md` is the instructions for an optional daily Claude review of the board.
