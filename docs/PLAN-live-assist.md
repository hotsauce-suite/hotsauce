# Plan: Live assist in Meetings

## Status

2026-12-19: building on Morgan's settled design (Q1–Q14).

## What it is

While a meeting records, **Live assist** watches the live transcript privately on your screen (no
bot joins the call), searches your Hotsauce workspace (docs, past meetings, tasks, notes, people,
files, saved links, connected team chat) and the live web using Claude, and surfaces scannable
cards in a collapsible right-hand pane (or a third **Assist** tab on phones):

- **Drafted answers** when someone else on the call asks a question (or anyone on a single-mic
  in-person recording).
- **Relevant context cards** when anyone mentions a project, person, doc, commitment, or external
  fact worth pulling up.
- **On-demand help** via a one-click **Answer last question** button and a quick ask box at the
  foot of the pane.

## Decisions (Morgan's answers, Q1–Q14)

- **Bot-free & private** (Q1, Q5): runs on top of Hotsauce's existing live meeting transcript;
  invisible to other participants, private to the member, and ephemeral (gone when the call ends),
  with one-click **Add to notes** on any card worth keeping.
- **Workspace + live web search** (Q2): searches the member's own Hotsauce workspace via the
  in-process MCP server (strictly read-only, respecting Personal/Team permissions) plus Anthropic's
  built-in `web_search_20250305` tool on the existing `ANTHROPIC_API_KEY` (no extra API keys).
- **Hybrid triggering** (Q3, Q8): off by default per call (one click in the top bar turns it on;
  optional auto-start switch in Settings → Meetings). When on, a fast Haiku listener checks new
  transcript lines every ~12 seconds, skips small talk and already-covered topics, and triggers
  Claude Sonnet only for real questions or concrete topics — alongside manual **Answer last
  question** and a free-text ask box.
- **Layout & card order** (Q4, Q6, Q12): collapsible right-hand pane beside Notes or Transcript on
  desktop and the Mac app; third tab (`Notes | Transcript | Assist`) on phones/narrow screens.
  Newest cards appear at the top so the latest answer is immediately visible without scrolling.
- **Card format & models** (Q9): ultra-scannable — a bold 1–2 sentence speakable answer or headline
  on top, 2–3 short bullets, clickable workspace and web source links, **Dig deeper**, and **Add to
  notes**. Haiku listens; Sonnet researches and streams answers.
- **Speaker awareness** (Q10): when the call separates your mic from call audio, automatic drafted
  answers trigger on others' questions (`track === 'them'`), while context cards trigger on topics
  mentioned by anyone. Single-mic recordings watch everyone.
- **Strictly read-only** (Q11): Live assist never exposes or calls write MCP tools during a call;
  the only write is the member clicking **Add to notes**.
- **Pre-loaded meeting context** (Q13): automatically feeds the meeting title, attendees, calendar
  description, and Meeting Prep context (recent notes, open commitments, tasks, docs, guests) into
  Live assist from the start.
- **Budget & naming** (Q7, Q14): named **Live assist** everywhere; counts token usage and web
  search requests toward the workspace's existing monthly AI assistant allowance.

## Requirements

1. R1 `openToolbox(..., { readOnly: true })` exposes and allows only tools with `readOnlyHint: true`. (unit)
2. R2 `buildMeetingContext` gathers meeting title, attendees, calendar event description, Meeting
   Prep summary, and current user notes with zero LLM calls. (unit)
3. R3 `detectLiveAssistOpportunity` enforces speaker rules (others' questions for `answer` on
   dual-track calls, anyone on single-mic; anyone for `context`) and skips covered topics, charging
   usage to `AssistantStore`. (unit)
4. R4 `streamLiveAssist` runs read-only workspace tools + `web_search_20250305`, streams SSE events
   (`meta`, `tool`, `text`, `sources`, `done`, `error`), extracts workspace & web sources, and
   charges token + web search cost to `AssistantStore`. (unit + server integration)
5. R5 `POST /api/meetings/sessions/:id/assist/detect` and `/assist/stream` enforce session
   ownership (403/404), AI configuration (`LLM_PROVIDER !== 'none'`), and monthly allowance (429).
   (server integration)
6. R6 Desktop `LiveMeeting` shows a **Live assist** toggle in the header and opens a collapsible
   right-hand pane with newest cards on top, **Answer last question**, quick ask input, **Dig
   deeper**, **Add to notes**, and dismiss. (component)
7. R7 Compact/phone `LiveMeeting` exposes **Assist** as a third tab in `ViewSwitch` (`Notes |
   Transcript | Assist`) without colliding with the floating Ask button. (component + WebKit check)
8. R8 **Add to notes** appends the card's summary into the live notepad via `MarkdownEditor`'s
   bridge so it syncs with the session and stays undoable. (component)
9. R9 Settings → Meetings includes a **Live assist** section with an auto-start toggle (off by
   default), indexed in `searchIndex.ts`. (component + searchIndex test)
10. R10 Critical journey in a real browser: start a meeting, enable Live assist, ask or trigger a
    card, see streamed answer + sources, click Add to notes, verify it lands in the notepad.
    (Playwright E2E)

## Support materials

- `docs/STATUS.md` (Meetings entry)
- `docs/ui-guide/meetings.md` (+ regenerated `guide.generated.ts`)
- `apps/web/src/mocks/meetingHandlers.ts` (demo mode Live assist endpoints)
- `apps/web/src/routes/settings/searchIndex.ts`
