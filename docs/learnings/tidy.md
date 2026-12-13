# Tidy suggestions

- **Anything that brings a file back from `.trash/` is a write path.** Any member can save any text
  into `.trash/` through the plain file API, so "restore" must not trust what it finds there. Files
  pointers name stored bytes by id alone, so a planted pointer would hand out someone else's upload.
  The guard that works without new state: `git log -1 <trash path>` must be the member's own
  `files: delete …` commit, and the pointer's id must match its file name.
- **Deleting a task deletes its comments.** `Tasks.remove` takes the comment thread with it, and
  restoring the task file does not bring the thread back. A bulk clean-up therefore skips tasks with
  comments rather than trying to restore them.
- **Duplicate files aren't always spare.** Links keeps saved PDFs under `Links/` and Forms keeps
  uploads under `Forms/`, and those apps point at their own copy. Exclude those folders before
  calling a same-bytes copy a duplicate.
- **Recompute on apply.** The review list can be minutes old. `apply` reruns the rule and acts only
  on items that still match, and counts the rest as skipped, so a stale list or a hand-made request
  can never archive something the rule wouldn't suggest.
- **Integration tests need a clock you can move.** `createServices(config, { tidyNow })` lets a test
  make things "now" and then jump 61 days, which is far simpler than back-dating git commits.
- **Tasks in a personal space can't take comments** ("Comments are for things the team shares"), so
  a test about tasks with comments must create them with `space: 'team'`.
