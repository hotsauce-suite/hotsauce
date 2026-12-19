# Plan: Google Drive File Import

## Status
- **State**: In progress
- **Goal**: Let members browse and import files from Google Drive directly inside Hotsauce — across Files, Sign, Send, file attachments (Docs, Notes, Tasks), Docs import, Tables import, Links PDFs, and Meetings recordings — using a single native Hotsauce Drive browser powered by existing Google sign-in.

## Settled Decisions
1. **Native Hotsauce Drive browser (`drive.readonly`)**: Reuses Clerk's Google OAuth token (`clerkGoogleGrant`) with on-demand incremental consent (`account.reauthorize`). No extra Google API keys or Picker popups, works cleanly in the Mac app's `WKWebView`.
2. **Suite-wide coverage with one shared picker**:
   - **Files**: Header "Import from Google Drive" button → imports into current space & folder (multi-select).
   - **Sign**: New three-tab "New envelope" modal (**Upload**, **Google Drive**, **Pick from Files**), saving new PDFs to `Personal → Sign` and opening straight into field placement.
   - **Send**: New **Google Drive** tab in the New Deck modal beside Upload and Pick from Files, saving exported PDFs to `Personal → Sent`.
   - **File attachments (`FilePicker`)**: "Import from Google Drive" option inside the shared attachment modal (covers Docs, Notes, and Tasks).
   - **Docs**: "Import from Google Drive" option in Docs import (converts Google Docs/Slides, Word, PowerPoint, RTF, HTML, Markdown into Hotsauce Docs).
   - **Tables**: "Import from Google Drive" option in Tables import (converts Google Sheets, Excel, CSV/TSV into Hotsauce Tables).
   - **Links**: "Import from Google Drive" option for adding PDFs/Google Docs to the reading list.
   - **Meetings**: "Import from Google Drive" option inside Upload Recording (imports audio/video files for transcription).
3. **One-time copy**: Imported files become regular Hotsauce files/items (stored in Git/object storage, searchable, no two-way sync).
4. **Native Google Workspace exports**:
   - In **Sign**, **Send**, and **Links**: Google Docs/Slides automatically export as **PDF**.
   - In **Docs** and **Tables**: Google Docs export as `.docx`, Google Slides as `.pptx`, Google Sheets as `.xlsx` and run through the existing importers.
   - In **Files** and **FilePicker**: Default to Office formats (`.docx`, `.xlsx`, `.pptx`) with an optional **"Import Google Docs/Sheets/Slides as PDF"** toggle in the picker.
5. **Views & selection**: My Drive (with folder navigation & breadcrumbs), Recent, Shared with me, Shared drives (when present), and Drive-wide search. Multi-select in Files/Docs/Links; single-select in Sign/Send/Tables/Meetings/FilePicker. File-level import (no recursive folder import in v1).
6. **Mac app consent handoff**: Because Google blocks OAuth inside `WKWebView`, one-time Drive consent opens in the default browser and returns to Hotsauce; after approval, browsing and importing happen natively inside the Mac app.

## Requirements
- **R1**: `GET /api/google-drive/status` reports whether the member has a Google grant with `drive.readonly` (or `no_google` / `missing_scope`).
- **R2**: `GET /api/google-drive/files` lists My Drive, Recent, Shared with me, Shared drives, folder contents, and search results, resolving Drive shortcuts and applying app-specific file type filters.
- **R3**: `POST /api/google-drive/import` downloads/exports selected Drive files server-side directly into Hotsauce Files (respecting space permissions, size limits, and search indexing).
- **R4**: `POST /api/google-drive/download` streams a single Drive file's downloaded/exported bytes to the authenticated browser for client-side import flows (Docs, Tables, Links, Meetings).
- **R5**: Clear error handling for missing scope (triggers one-click incremental consent), disabled Google Drive API (admin hint), and Google's 10 MB export limit.
- **R6**: Dev mode (`AUTH_MODE=dev`) and Demo mode (`apps/web/src/mocks/`) provide realistic sample Drive files so local dev, Playwright E2E, and demo.hotsauce.work work without real Google credentials.
- **R7**: Mac app (`SuiteRouter.swift`) opens incremental Google Drive consent URLs in the system browser instead of hijacking them to `/desktop/connect`.
- **R8**: Docs (`docs/STATUS.md`, `docs/ui-guide/`) updated and passing all CI gates.
