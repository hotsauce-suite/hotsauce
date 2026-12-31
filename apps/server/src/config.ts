import path from 'node:path'
import { z } from 'zod'

export const CLOUDFLARE_REPOS =
  'On Cloudflare the server’s disk is temporary: keep repositories in a GitHub organization'
export const CLOUDFLARE_MEDIA =
  'On Cloudflare the server’s disk is temporary: keep Clips videos and meeting audio in Cloudflare R2'

const csv = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)

/** An S3-compatible bucket, from the S3_* variables or, failing those, the R2_* ones. */
export interface ObjectStoreConfig {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

function objectStore(c: {
  S3_ENDPOINT?: string | undefined
  S3_REGION: string
  S3_BUCKET?: string | undefined
  S3_ACCESS_KEY_ID?: string | undefined
  S3_SECRET_ACCESS_KEY?: string | undefined
  R2_ACCOUNT_ID?: string | undefined
  R2_ACCESS_KEY_ID?: string | undefined
  R2_SECRET_ACCESS_KEY?: string | undefined
  R2_BUCKET?: string | undefined
}): ObjectStoreConfig | null {
  if (c.S3_ENDPOINT && c.S3_BUCKET && c.S3_ACCESS_KEY_ID && c.S3_SECRET_ACCESS_KEY) {
    return {
      endpoint: c.S3_ENDPOINT,
      region: c.S3_REGION,
      bucket: c.S3_BUCKET,
      accessKeyId: c.S3_ACCESS_KEY_ID,
      secretAccessKey: c.S3_SECRET_ACCESS_KEY,
    }
  }
  if (c.R2_ACCOUNT_ID && c.R2_ACCESS_KEY_ID && c.R2_SECRET_ACCESS_KEY && c.R2_BUCKET) {
    return {
      endpoint: `https://${c.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      region: 'auto',
      bucket: c.R2_BUCKET,
      accessKeyId: c.R2_ACCESS_KEY_ID,
      secretAccessKey: c.R2_SECRET_ACCESS_KEY,
    }
  }
  return null
}

const DEV_WEBHOOK_SECRET = 'dev-webhook-secret'
const MIN_WEBHOOK_SECRET_LENGTH = 32

export const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    PUBLIC_URL: z.string().url().default('http://localhost:3000'),
    // Old addresses of this instance (comma-separated hosts): pages there redirect to PUBLIC_URL.
    LEGACY_HOSTS: z.string().default('').transform(csv),
    DATA_DIR: z.string().default('./.data'),

    // Which edition this instance serves: the full suite or the standalone Meetings + Dictation
    // app (docs/PLAN-hotsauce-voice.md).
    APP_EDITION: z.enum(['full', 'voice']).default('full'),
    // Who this instance is for (ARCHITECTURE §11). The setup wizard saves these; env wins.
    ORG_NAME: z.string().default(''),
    // The name people see everywhere in the app. An organization might set "Acme Office".
    PRODUCT_NAME: z.string().trim().min(1).optional(),
    // The organization's team chat, shown as a link in the app rail. Optional.
    CHAT_URL: z.string().url().optional(),
    // Seals provider keys saved through the wizard. Generated on the volume when unset.
    HOTSAUCE_MASTER_KEY: z.string().optional(),
    // Retired master keys, comma-separated, kept only until one restart has sealed everything
    // again under HOTSAUCE_MASTER_KEY (docs/self-host.md "Keys").
    HOTSAUCE_PREVIOUS_MASTER_KEYS: z.string().optional(),
    // Set by main.ts when the organization hasn't finished the setup wizard yet.
    HOTSAUCE_SETUP_PENDING: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((v) => v === 'true' || v === '1'),

    // Where this instance runs (docs/PLAN-cloudflare-deploy.md). On `cloudflare` the disk is
    // temporary, so setup insists on repositories in GitHub and video and audio in R2.
    HOTSAUCE_PLATFORM: z.enum(['server', 'cloudflare', 'vercel']).default('server'),
    // On Fly, a token for this app lets Settings → Organization update it (PLAN-releases-and-updates).
    FLY_API_TOKEN: z.string().optional(),
    // The state mirror's store; main.ts reads these before config loads. Off when unset.
    // Empty means off, as in an env file with `STATE_URL=`.
    STATE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
    STATE_SYNC_MS: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce.number().int().positive().optional(),
    ),

    // Search by meaning (docs/PLAN-search-by-meaning.md): a small model on this server. On by
    // default, off in tests. MODELS_DIR is where the Docker image keeps the model; without it there,
    // the server downloads it once into DATA_DIR/models.
    SEMANTIC_SEARCH: z.enum(['on', 'off']).optional(),
    MODELS_DIR: z.string().optional(),

    AUTH_MODE: z.enum(['clerk', 'dev']).default('clerk'),
    CLERK_SECRET_KEY: z.string().optional(),
    CLERK_PUBLISHABLE_KEY: z.string().optional(),
    ALLOWED_EMAIL_DOMAINS: z.string().default('').transform(csv),
    // Exact addresses outside those domains who may also sign in (invited people).
    ALLOWED_EMAILS: z.string().default('').transform(csv),
    ADMIN_EMAILS: z.string().default('').transform(csv),

    HOST_KIND: z.enum(['local', 'forgejo', 'github']).default('local'),
    LOCAL_HOST_DIR: z.string().optional(),
    FORGEJO_URL: z.string().url().optional(),
    FORGEJO_TOKEN: z.string().optional(),
    FORGEJO_ORG: z.string().optional(),
    GITHUB_TOKEN: z.string().optional(),
    GITHUB_ORG: z.string().optional(),

    HOTSAUCE_COMMITTER_NAME: z.string().optional(),
    HOTSAUCE_COMMITTER_EMAIL: z.string().email().optional(),
    // The old names, still read so existing deployments keep their committer.
    HEARTH_COMMITTER_NAME: z.string().optional(),
    HEARTH_COMMITTER_EMAIL: z.string().email().optional(),
    WEBHOOK_SECRET: z.string().default(DEV_WEBHOOK_SECRET),
    POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
    IDLE_COMMIT_MS: z.coerce.number().int().positive().default(60_000),

    // Meetings (ARCHITECTURE §7.1). Providers default to the fakes in development and test, and
    // to the real ones in production, which refuses the fakes.
    ASR_PROVIDER: z.enum(['fake', 'deepgram', 'none']).optional(),
    DEEPGRAM_API_KEY: z.string().optional(),
    LLM_PROVIDER: z.enum(['fake', 'anthropic', 'none']).optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    ENHANCE_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    CHAT_MODEL: z.string().min(1).default('claude-opus-5-5'),
    // After-call transcript cleanup (ARCHITECTURE §7.11): the spelling pass's model.
    CLEANUP_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    // Hotsauce Dictate's cleanup pass runs on every dictation, so it uses a fast model.
    DICTATION_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    // The cleanup a member can pick as "Careful" (docs/PLAN-dictate-models.md): better with names
    // and long rambles, a little slower.
    DICTATION_CAREFUL_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    // Hotsauce Clips (ARCHITECTURE §10): the title and summary model, and where ffmpeg is.
    CLIPS_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    // Hotsauce Tasks (ARCHITECTURE §12.2): Ramble turns a voice note into quick-add lines.
    TASKS_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    // Themes from a prompt (docs/PLAN-ai-themes.md): the model that designs a member's theme.
    THEMES_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    // Saved links (ARCHITECTURE §23): how pages are fetched (fake in development and test), and
    // the model that summarizes and tags them.
    LINK_FETCH: z.enum(['live', 'fake']).optional(),
    LINKS_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    // Agent briefs (ARCHITECTURE §13): the model that writes each member's nightly brief, and the
    // local hour after which it is due.
    BRIEF_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    // Draft slides (docs/PLAN-slides.md): the model that turns a doc into a deck.
    SLIDES_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    // The built-in assistant (docs/PLAN-assistant.md). Unset, an admin picks in Settings (default
    // Claude Sonnet 5.5); set, it wins. The limit is US dollars per member per month, 0 for none.
    ASSISTANT_MODEL: z.string().min(1).optional(),
    ASSISTANT_MONTHLY_LIMIT_USD: z.coerce.number().min(0).optional(),
    BRIEF_HOUR: z.coerce.number().int().min(0).max(23).default(4),
    // Chat as context (docs/PLAN-chat-context.md): how often the rooms an admin switched on are
    // read (0 never), and how many days back each pass re-reads threads.
    CHAT_READ_INTERVAL_MS: z.coerce.number().int().min(0).default(300_000),
    CHAT_THREAD_DAYS: z.coerce.number().int().min(0).max(90).default(7),
    BRIEF_REFRESH_GAP_SECONDS: z.coerce.number().int().min(0).default(60),
    // Briefcast (docs/plans/2026-11-12-briefcast.md): the morning audio briefing. The script
    // model, the voice (OpenAI text to speech; fake in development and test), and the local hour
    // by which each weekday's episode is ready.
    BRIEFCAST_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    // 1–11: writing starts an hour before and catches up until noon.
    BRIEFCAST_HOUR: z.coerce.number().int().min(1).max(11).default(6),
    TTS_PROVIDER: z.enum(['fake', 'openai', 'none']).optional(),
    OPENAI_API_KEY: z.string().optional(),
    TTS_MODEL: z.string().min(1).default('gpt-4o-mini-tts'),
    TTS_VOICE: z.string().min(1).default('marin'),
    FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
    FFPROBE_PATH: z.string().min(1).default('ffprobe'),
    KEEP_AUDIO: z
      .enum(['true', 'false', '1', '0'])
      .default('false')
      .transform((v) => v === 'true' || v === '1'),
    // Kept meeting audio older than this many days (by recording date) is deleted once a day;
    // the note and transcript stay. 0 keeps it forever.
    MEETING_AUDIO_RETENTION_DAYS: z.coerce.number().int().min(0).max(36_500).default(90),
    // Where kept audio goes: Cloudflare R2, a folder on the volume (dev and test), or nowhere, in
    // which case "Keep audio" isn't offered. Defaults to r2 when its keys are set, else local in
    // development and test and none in production.
    // `s3` is the same as `r2`: any S3-compatible bucket (the R2_* or S3_* variables below).
    AUDIO_STORE: z
      .enum(['none', 'local', 'r2', 's3'])
      .optional()
      .transform((v) => (v === 's3' ? ('r2' as const) : v)),
    R2_ACCOUNT_ID: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    // Any S3-compatible service (AWS S3, Backblaze B2, Wasabi, MinIO, Garage, R2): these win over
    // the R2_* ones. Path-style URLs: <endpoint>/<bucket>/<key>.
    S3_ENDPOINT: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
    S3_REGION: z.string().min(1).default('auto'),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    // Daily backups of DATA_DIR to the object store (docs/PLAN-backups-storage.md): on whenever a
    // bucket is configured, after BACKUP_HOUR (UTC) each day, under BACKUP_PREFIX.
    BACKUP: z.enum(['on', 'off']).default('on'),
    BACKUP_HOUR: z.coerce.number().int().min(0).max(23).default(3),
    BACKUP_PREFIX: z.string().default('backups/'),
    // The instance's folder under BACKUP_PREFIX. Unset: the address's host the first time a backup
    // runs, then kept on the volume so a move to a new address keeps the same folder.
    BACKUP_FOLDER: z
      .string()
      .regex(/^[A-Za-z0-9._-]+$/, 'BACKUP_FOLDER is one folder name: letters, digits, . _ -')
      .optional(),
    // App-level AES-256-GCM encryption for uploaded backups (docs/PLAN-crypto-hardening.md F1).
    // Never stored in the bucket; when set, backups upload as `.tar.gz.enc`.
    HOTSAUCE_BACKUP_KEY: z.string().min(1).optional(),
    // Comma-separated retired backup keys accepted when restoring older encrypted backups.
    HOTSAUCE_BACKUP_PREVIOUS_KEYS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    // Web push for meeting reminders (PRD §6.1); reminders are off without both keys.
    // Generate a pair with `npx web-push generate-vapid-keys`.
    APNS_KEY_ID: z.string().optional(),
    APNS_TEAM_ID: z.string().optional(),
    APNS_PRIVATE_KEY: z.string().optional(),
    APNS_TOPIC: z.string().optional(),
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().optional(),
    // Google Calendar sync (ARCHITECTURE §7.8): every member's calendar this often.
    CALENDAR_SYNC_MINUTES: z.coerce.number().positive().default(5),
    // Booking links' robot check (ARCHITECTURE §19.5): the site key is public (fly.toml), the
    // secret is a Fly secret. Without both, production takes no bookings.
    TURNSTILE_SITE_KEY: z.string().optional(),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    // Sign's email (docs/PLAN-sign.md R12): Resend's key and the address mail comes from, like
    // sign@mail.example.com. Without both, Sign gives the sender links to copy instead.
    RESEND_API_KEY: z.string().optional(),
    // Extra Android signing fingerprints the server vouches for in /.well-known/assetlinks.json
    // (docs/PLAN-android.md R4), comma-separated SHA-256s like AB:CD:…; the published app's are
    // always included. For your own build of the Android app.
    ANDROID_CERT_SHA256: z
      .string()
      .trim()
      .regex(
        /^([0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31})(\s*,\s*[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){31})*$/,
        'ANDROID_CERT_SHA256 must be SHA-256 fingerprints like AB:CD:…, comma-separated',
      )
      .optional(),
    MAIL_FROM: z.string().trim().email().optional(),
    // Test only: `record` keeps reminder pushes in memory for e2e (GET /api/test/pushes).
    PUSH_SENDER: z.enum(['web', 'record']).default('web'),
    // A recording session with no socket for this long, or older than the maximum, is stopped
    // and saved by the server, so a tab that died doesn't record forever.
    SESSION_IDLE_STOP_MINUTES: z.coerce.number().int().positive().default(120),
    SESSION_MAX_HOURS: z.coerce.number().int().positive().default(8),
    // Send feedback (docs/plans/2026-11-12-feedback.md): filed as issues in this GitHub repo
    // ("owner/name") with a token that can only read and write its issues and contents (the
    // contents hold feedback screenshots, docs/PLAN-feedback-screenshots.md). Off without both;
    // development and test keep feedback in memory.
    FEEDBACK_REPO: z
      .string()
      .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'FEEDBACK_REPO must look like owner/name')
      .optional(),
    FEEDBACK_GITHUB_TOKEN: z.string().optional(),
    // Where the team sorts the feedback (a GitHub project board, say): Send feedback links to it.
    // Shown to every member, so only set an address they can open (docs/PLAN-feedback-everyone.md).
    FEEDBACK_BOARD_URL: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://'), 'FEEDBACK_BOARD_URL must start with https://')
      .optional(),
    FEEDBACK_MODEL: z.string().min(1).default('claude-haiku-5-5'),
  })
  .transform((c) => {
    const production = c.NODE_ENV === 'production'
    // A fresh instance with no sign-in keys yet starts in setup mode: only the wizard works.
    const setup = c.AUTH_MODE === 'clerk' && !c.CLERK_SECRET_KEY && c.HOTSAUCE_SETUP_PENDING
    const publicHost = (() => {
      try {
        return new URL(c.PUBLIC_URL).hostname
      } catch {
        return 'localhost'
      }
    })()
    const committerEmail =
      c.HOTSAUCE_COMMITTER_EMAIL ??
      c.HEARTH_COMMITTER_EMAIL ??
      `hotsauce@${publicHost.includes('.') ? publicHost : 'hotsauce.invalid'}`
    const productName =
      c.PRODUCT_NAME ?? (c.APP_EDITION === 'voice' ? 'Hotsauce Voice' : 'Hotsauce')
    return {
      ...c,
      PRODUCT_NAME: productName,
      AUTH_MODE: setup ? ('setup' as const) : c.AUTH_MODE,
      // Development and test sign in as people at example.test unless told otherwise.
      ALLOWED_EMAIL_DOMAINS:
        c.ALLOWED_EMAIL_DOMAINS.length === 0 && !production
          ? ['example.test']
          : c.ALLOWED_EMAIL_DOMAINS,
      HOTSAUCE_COMMITTER_NAME: c.HOTSAUCE_COMMITTER_NAME ?? c.HEARTH_COMMITTER_NAME ?? productName,
      HOTSAUCE_COMMITTER_EMAIL: committerEmail,
      VAPID_SUBJECT: c.VAPID_SUBJECT ?? `mailto:${committerEmail}`,
      // In production a provider without a key is 'none': its features say "add a key" instead
      // of refusing to start, so an organization can bring its own keys later.
      ASR_PROVIDER:
        c.ASR_PROVIDER ?? (production ? (c.DEEPGRAM_API_KEY ? 'deepgram' : 'none') : 'fake'),
      TTS_PROVIDER:
        c.TTS_PROVIDER ?? (production ? (c.OPENAI_API_KEY ? 'openai' : 'none') : 'fake'),
      LLM_PROVIDER:
        c.LLM_PROVIDER ?? (production ? (c.ANTHROPIC_API_KEY ? 'anthropic' : 'none') : 'fake'),
      LINK_FETCH: c.LINK_FETCH ?? (production ? ('live' as const) : ('fake' as const)),
      OBJECT_STORE: objectStore(c),
      // Without a bucket, video and kept audio go on the data volume (DATA_DIR), which every
      // supported host persists; AUDIO_STORE=none turns Clips and kept audio off.
      AUDIO_STORE: c.AUDIO_STORE ?? (objectStore(c) ? ('r2' as const) : ('local' as const)),
    }
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV === 'production' && c.ASR_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['ASR_PROVIDER'],
        message: 'the fake transcriber is not allowed in production',
      })
    }
    if (c.NODE_ENV === 'production' && c.LLM_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['LLM_PROVIDER'],
        message: 'the fake language model is not allowed in production',
      })
    }
    if (c.NODE_ENV === 'production' && c.LINK_FETCH === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['LINK_FETCH'],
        message: 'stand-in pages for saved links are not allowed in production',
      })
    }
    if (c.NODE_ENV === 'production' && c.TTS_PROVIDER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['TTS_PROVIDER'],
        message: 'the fake voice is not allowed in production',
      })
    }
    if (c.TTS_PROVIDER === 'openai' && !c.OPENAI_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAI_API_KEY'],
        message: 'OPENAI_API_KEY is required when TTS_PROVIDER=openai',
      })
    }
    if (c.ASR_PROVIDER === 'deepgram' && !c.DEEPGRAM_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEEPGRAM_API_KEY'],
        message: 'DEEPGRAM_API_KEY is required when ASR_PROVIDER=deepgram',
      })
    }
    if (c.AUDIO_STORE === 'r2' && !c.OBJECT_STORE) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUDIO_STORE'],
        message:
          'a bucket is required when AUDIO_STORE=r2: S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET',
      })
    }
    // A Cloudflare Container's disk is wiped on every restart: repositories and video can't live
    // on it (docs/PLAN-cloudflare-deploy.md R9). Setup mode runs before either is chosen.
    if (c.HOTSAUCE_PLATFORM === 'cloudflare' && c.AUTH_MODE !== 'setup') {
      if (c.HOST_KIND === 'local') {
        ctx.addIssue({
          code: 'custom',
          path: ['HOST_KIND'],
          message: CLOUDFLARE_REPOS,
        })
      }
      if (c.AUDIO_STORE === 'local') {
        ctx.addIssue({
          code: 'custom',
          path: ['AUDIO_STORE'],
          message: CLOUDFLARE_MEDIA,
        })
      }
    }
    if (Boolean(c.VAPID_PUBLIC_KEY) !== Boolean(c.VAPID_PRIVATE_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['VAPID_PRIVATE_KEY'],
        message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set together, or not at all',
      })
    }
    if (c.KEEP_AUDIO && c.AUDIO_STORE === 'none') {
      ctx.addIssue({
        code: 'custom',
        path: ['KEEP_AUDIO'],
        message: 'KEEP_AUDIO=true needs somewhere to keep it: set AUDIO_STORE (r2 or local)',
      })
    }
    if (c.LLM_PROVIDER === 'anthropic' && !c.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic',
      })
    }
  })
  .superRefine((c, ctx) => {
    // Fail closed: header-based dev auth is only ever allowed in development and test.
    if (c.PUSH_SENDER === 'record' && c.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['PUSH_SENDER'],
        message: 'PUSH_SENDER=record is only allowed when NODE_ENV is test',
      })
    }
    if (c.AUTH_MODE === 'dev' && c.NODE_ENV !== 'development' && c.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        message: 'AUTH_MODE=dev is only allowed when NODE_ENV is development or test',
      })
    }
    if (c.AUTH_MODE === 'clerk' && !c.CLERK_SECRET_KEY) {
      ctx.addIssue({ code: 'custom', message: 'CLERK_SECRET_KEY is required when AUTH_MODE=clerk' })
    }
    // An exact member list is enough for a private deployment. Never allow an empty list.
    if (
      c.AUTH_MODE !== 'setup' &&
      c.NODE_ENV === 'production' &&
      c.ALLOWED_EMAIL_DOMAINS.length === 0 &&
      !c.ALLOWED_EMAILS.some((address) => z.email().safeParse(address).success)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOWED_EMAIL_DOMAINS'],
        message: 'Set ALLOWED_EMAIL_DOMAINS or list individual addresses in ALLOWED_EMAILS',
      })
    }
    if (c.HOST_KIND === 'forgejo' && !(c.FORGEJO_URL && c.FORGEJO_TOKEN && c.FORGEJO_ORG)) {
      ctx.addIssue({
        code: 'custom',
        message: 'FORGEJO_URL, FORGEJO_TOKEN and FORGEJO_ORG are required',
      })
    }
    if (c.HOST_KIND === 'github' && !(c.GITHUB_TOKEN && c.GITHUB_ORG)) {
      ctx.addIssue({ code: 'custom', message: 'GITHUB_TOKEN and GITHUB_ORG are required' })
    }
    // The secret is all that stops anyone from triggering syncs through the public webhook.
    if (
      c.NODE_ENV === 'production' &&
      c.HOST_KIND !== 'local' &&
      (c.WEBHOOK_SECRET === DEV_WEBHOOK_SECRET ||
        c.WEBHOOK_SECRET.length < MIN_WEBHOOK_SECRET_LENGTH)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEBHOOK_SECRET'],
        message: `WEBHOOK_SECRET must be set to a random value of at least ${MIN_WEBHOOK_SECRET_LENGTH} characters in production`,
      })
    }
  })
  .transform((c) => ({
    ...c,
    DATA_DIR: path.resolve(c.DATA_DIR),
    SEMANTIC_SEARCH: c.SEMANTIC_SEARCH ?? (c.NODE_ENV === 'test' ? 'off' : 'on'),
    MODELS_DIR: c.MODELS_DIR === undefined ? undefined : path.resolve(c.MODELS_DIR),
    LOCAL_HOST_DIR: path.resolve(c.LOCAL_HOST_DIR ?? path.join(c.DATA_DIR, 'remotes')),
  }))

export type Config = z.infer<typeof ConfigSchema>

/** Parse config from an env-like object. Throws a readable error listing every problem. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = ConfigSchema.safeParse(env)
  if (!result.success) {
    const lines = result.error.issues.map(
      (i) => `  ${i.path.join('.') || '(config)'}: ${i.message}`,
    )
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`)
  }
  return result.data
}
