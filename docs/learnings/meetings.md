# Meetings: learnings

## Meeting prep on Coming up (Dec 2026, PLAN-meeting-prep)

- People already gathers everything a per-meeting view needs (history per email, open tasks,
  members, About notes). Adding `People.prep` as a method reused one gather instead of a new
  service; Today's `prepLine` was the existing one-line fallback.
- Tasks can only be assigned to members, so "open tasks with an outside guest" has to come from
  the member's own tasks that name them, plus unticked items in the shared notes. A first test
  that assigned a task to a guest failed with "No member called …".
- Only the General template has a `## Decisions` heading; customer-call and 1:1 notes say
  "Next steps". Read both, and match "None recorded." as a whole line, not a prefix, or
  "Nothing ships before Q2" disappears.
- The calendar on Meetings home reloads with new objects every minute: an effect keyed on the
  event object refetches each time. Key on `id` and `start`.
- Notes in a personal and the team space for one event dedupe on `calendar_event_id`, not
  date + title (dates are written differently).
- Swift can't build in the cloud; `swift test` runs on the PR's mac-app check. Waits on the page
  (`apiGet`) have no timeout, so poll a box for at most a few seconds (as SelfTest does) rather
  than holding a reminder on it.
- Landing feature lists live in `site/public/apps.json`; `node site/sync-apps.mjs` rewrites
  index.html. Editing index.html alone fails the site test.
