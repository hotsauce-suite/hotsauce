---
about: Settings: your account, notifications, appearance, connections, apps, tools, updates and the organization.
help: https://hotsauce.work/help/settings.html
---
# Settings

Settings is where you set things up for yourself. Tool-specific settings live under Tools, and admins also see Organization.

## Open Settings

Click your initials or photo at the bottom of the left bar → **Settings**, or press {key:go.settings}. It opens [Settings](/settings). On a phone, tap Apps, then Settings. In the Mac app, ⌘ , opens This Mac.

## Find a setting

Type in Search settings at the top of the menu (or press {key:global.search}). Everyday words work, like “dark mode”.

## Turn on notifications

1. Open [Settings](/settings) (General).
2. Turn on Notifications on this device and allow them when your browser asks.
3. Press Send test notification.

## Change the app icon

1. Open [Settings → Appearance](/settings/appearance) and find App icon.
2. Pick Standard, Warm, Dark, Spruce, Plain or Seasonal (it changes with the season where you are).
3. The browser tab changes at once, and so does the Dock icon in the Mac app. The pick is for this device only. An icon already on a phone’s home screen changes when the phone next checks, or when you add it again.

## Check for updates

Click the version block at the bottom left of Settings to open [Updates](/settings/updates), or press **Check for updates** under it to check right away. Updates shows both your Mac app and server versions, whether an update is available, and lets you restart into a ready Mac app update or update the server (admins).

## The pages

- [General](/settings): Account and Sign out, Notifications, Keyboard (single-key shortcuts on or off) and Weather.
- [Appearance](/settings/appearance): System, light, dark, Follow the sun or a theme you make; the app icon; Today’s sky; seasonal touches. To hear a calm sound when you finish a task, send a comment or clear Needs you, turn on Play a calm sound for small wins (off until you do, kept on this device; it uses your Dictate sound style).
- [This Mac](/settings/mac): only in the Mac app. Open at login, menu bar icon, Needs you badge count and macOS permissions.
- [Connections](/settings/connections): **Copy setup prompt** (one click creates a personal token and copies a pasteable setup prompt for Claude Code, Cursor or Codex), manual personal tokens, and connecting Claude, ChatGPT or Grok by signing in.
- [Hotsauce Apps](/settings/apps): the Mac app, installing the web app, phone shortcuts, iPhone dictation, the Android app and the Chrome extension.
- [Hotsauce 101](/settings/101): a card and short video for every app.
- Tools → [Dictate](/settings/dictate): speech and cleanup models, offline speech model, send key and sounds, **Per-app modes** (reusable Coding, Email, Chat and custom modes auto-activated by Mac app), How I write, and on a Mac: dictation shortcut, microphone, mouse button, mode, edge glow, dictation history and connected account.
- Tools → [Meetings](/settings/meetings): which Google calendars Meetings reads, the Chrome extension for Google Meet, and on a Mac: meeting reminders and automatic call detection. For a second account, tick its calendar and choose All meetings on this calendar to see invitations sent to that address. Shared calendars default to meetings you organize, created or are invited to, and a teammate’s calendar only ever shows those. Under a ticked calendar, Settings says how many upcoming meetings it leaves out (click Show all meetings to see them), or why Meetings can’t read it (ask its owner to share it with your sign-in address and choose See all event details, or untick it). A calendar shared as free/busy only is greyed out. A calendar missing from the list isn’t shared with the Google account you sign in with yet.
- Tools → [Screenshots](/settings/screenshots): on a Mac, the screenshot shortcut (⌥⇧4), save folder, clipboard, save and preview choices.
- Tools → [Breaks](/settings/breaks): screen-break reminders, interval, length, animation, end chime and working hours.
- [Updates](/settings/updates): Mac app and workspace server versions, update status and Check for updates.
- [What’s new](/settings/whats-new): the changes in each release. From December 1 to January 31, the Settings sidebar also links to your [Year in review](/meetings/recap).
- Organization (admins): Workspace, Brand, People and access, AI, Data (storage and backups) and Usage. People and access has **Offline copies**: untick **Keep copies on devices for reading offline** to stop phones and computers keeping a copy of what members read.

## Move to a new address (admins)

1. Open [Settings → Organization → Workspace](/settings/organization) and find Address.
2. Type the new address and press Check. Each step shows a tick when it’s done, or what to do, with a copy button for values to paste elsewhere (DNS, Google, Turnstile).
3. Press Check again after each step. When the new address reaches the server, press Switch to the new address, or, with a Clerk production instance, Switch when Clerk moves and then change the domain in Clerk.
4. Open the new address and sign in again. Old addresses keep forwarding; Stop forwarding under Address ends that.
5. Add AI tools that connect by signing in (Claude or ChatGPT connectors, team chat apps) again with the new address followed by /mcp. They won't sign in at the old one.

## Update a chat room’s link (admins)

1. Open [Settings → Organization → Workspace](/settings/organization#chat-rooms) and find **Chat rooms**.
2. Press **Update link** beside the room whose webhook or bot key changed.
3. Paste the new Slack-compatible webhook URL and press **Save link**. Connected forms, check-ins and previously copied chat history stay intact.

## Sign out

Open [Settings](/settings) → Account → Sign out.
