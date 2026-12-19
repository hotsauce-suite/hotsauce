# Deploying Hotsauce Voice on Fly.io

Hotsauce Voice runs from the exact same container image as Hotsauce (`ghcr.io/hotsauce-suite/hotsauce:latest`), turned into a focused Meetings + Dictation app with one environment variable: `APP_EDITION=voice`.

## 1. Create a clean Fly.io app & volume

```sh
fly apps create hotsauce-voice
fly volumes create hotsauce_voice_data --size 5 --region sjc -a hotsauce-voice
```

Use a clean, dedicated `fly.toml` pointing at `ghcr.io/hotsauce-suite/hotsauce:latest` with the volume mounted at `/data`.

## 2. Set secrets & Voice edition config

```sh
fly secrets set -a hotsauce-voice \
  APP_EDITION=voice \
  PRODUCT_NAME="Hotsauce Voice" \
  PUBLIC_URL="https://voice.yourdomain.com" \
  DATA_DIR="/data" \
  HOST_KIND="local" \
  AUTH_MODE="clerk" \
  CLERK_SECRET_KEY="sk_live_..." \
  CLERK_PUBLISHABLE_KEY="pk_live_..." \
  ALLOWED_EMAILS="morgan@havenready.com,rajiv@havenready.com" \
  ADMIN_EMAILS="morgan@havenready.com,rajiv@havenready.com" \
  ANTHROPIC_API_KEY="sk-ant-..." \
  DEEPGRAM_API_KEY="..."
```

Optional extras:
- **Google Calendar:** Enable Google sign-in with `calendar.readonly` in Clerk so upcoming calls and prep cards appear automatically.
- **Keep live audio by default:** Leave `KEEP_AUDIO` unset (off by default; per-meeting toggle stays available, and uploaded audio files always keep their audio).

## 3. Install as a PWA on Android & iPhone

- **Android (Chrome):** Open `https://voice.yourdomain.com`, sign in, tap the browser menu → **Add to Home screen** → **Install**. Long-press the **Hotsauce Voice** icon anytime for **Record now** or **Quick dictate**.
- **iPhone (Safari):** Open `https://voice.yourdomain.com`, sign in, tap **Share** → **Add to Home Screen**.

## 4. Optional Phase 2 companions

- **Standalone Mac app (`Hotsauce Voice.app`):** Open **Settings → Hotsauce Voice Apps** on your deployed server (`https://voice.yourdomain.com/settings/apps`) and click **Download for Mac** (`HotsauceVoice.dmg`). It installs cleanly side-by-side with full `Hotsauce.app` (separate bundle ID `dev.hotsauce.voice`, mic-badged Dock icon, isolated storage and `hearth-voice://` deep links) with 1-second bot-free call detection, global dictation hotkey, and offline Cohere Transcribe 2 Nano.
- **iPhone Dictate keyboard:** Connect the TestFlight iOS app to `https://voice.yourdomain.com` for system-wide voice typing inside any iPhone app.
- **Claude / ChatGPT (MCP):** Open **Settings → Connections** in Hotsauce Voice to connect Claude or ChatGPT to your meeting notes and transcripts (Meetings-only MCP tools).
