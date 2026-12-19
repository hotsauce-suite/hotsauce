# Plan: Google Contacts Import

## Status
- **State**: In progress
- **Goal**: Let members import saved contacts from Google Contacts into Hotsauce People, using their existing Google sign-in with on-demand read-only permission (`contacts.readonly`), a searchable label-filterable picker, safe fill-missing-only merging, and an optional Phone field on People profiles.

## Settled Decisions
1. **Searchable, label-filterable picker**: Clicking **Google Contacts** in People opens a modal showing saved Google Contacts with search, Google Contact group/label filter, Select all / individual checkboxes, an "Already in People" badge, and a clear note that imported contacts are shared with Team People.
2. **Fill missing details only (never overwrite)**: When an imported contact's email already exists in Hotsauce People, only blank profile fields (`name`, `role`, `organization`, `location`, `phone`, `linkedIn`) are filled, new labels are merged into `tags` (capped at 12), and Google Contacts notes are written into `About` only when `About` is empty. Existing saved Hotsauce fields always win.
3. **Contacts without emails, Phone field, and About notes**:
   - Contacts without an email address are filtered out automatically, with a quiet count shown in the picker.
   - Add an optional `phone` field to People profiles (`Profile` schema + `ProfileForm` + `Details` view, backwards-compatible with existing `people/<email>.md` files).
   - Google Contacts biography/notes copy into the person's `About` note only if `About` is currently empty.
4. **Saved Google Contacts only (`contacts.readonly`)**: Reads `people.googleapis.com/v1/people/me/connections` and `contactGroups` (not "Other contacts").
5. **Mac app consent handoff**: Same browser handoff as Google Drive (`contacts.readonly` added to `SuiteRouter.isGoogleConsent`).

## Requirements
- **R1**: `Profile` accepts optional `phone` (single line, max 60 chars, defaults to `''` for older profiles).
- **R2**: `GET /api/people/google-contacts/status` reports `ok | no_google | missing_scope | api_disabled | error`.
- **R3**: `GET /api/people/google-contacts` fetches saved Google Contacts + contact group labels, filters out contacts without emails (reporting `skippedWithoutEmail`), marks contacts already in People (`exists: true`), and maps `name`, `email`, `role`, `organization`, `location`, `phone`, `linkedIn`, `notes`, and `labels`.
- **R4**: `POST /api/people/google-contacts/import` imports selected contacts into Team People (`people/<email>.md`), creating new profiles or filling only missing fields on existing ones, in a single clean Git commit per batch (or sequential commits) and returning `{ created, updated, skipped, errors }`.
- **R5**: Dev mode (`AUTH_MODE=dev`) and Demo mode (`apps/web/src/mocks/`) provide realistic sample Google Contacts & labels for local testing, E2E, and `demo.hotsauce.work`.
- **R6**: `docs/STATUS.md` and `docs/ui-guide/people.md` updated and passing all CI gates.
