# Plan: Transcribe an uploaded audio or video file into a meeting note

## Problem
Users frequently have recorded calls, interviews, voice memos, or videos from outside Hotsauce (`.m4a`, `.mp3`, `.wav`, `.ogg`, `.webm`, `.mp4`, `.mov`) — either on their computer or already saved in Hotsauce Files — and want a diarized transcript and structured AI meeting note without re-playing audio into a microphone.

## Goal
Support uploading any audio or video file (up to 500 MB) from **Meetings → Upload recording**, or clicking **Transcribe as meeting note** on any audio/video file already in **Files**, extracting its audio cleanly with `ffmpeg`, running diarized transcription (`Speaker 1`, `Speaker 2`, …), saving a standard meeting note (General template, title from filename) + `.transcript.md`, and opening the new note with automatic AI enhancement.

## Requirements
- **R1 — Chunked upload & media extraction (`apps/server/src/meetings/uploads.ts`, `api/meetings.ts`):**
  - Accept `.m4a`, `.mp3`, `.wav`, `.ogg`, `.webm`, `.mp4`, `.mov` up to 500 MB in 8 MB chunks (`POST /api/meetings/uploads`, `PUT /api/meetings/uploads/:id/chunk?index=N`, `POST /api/meetings/uploads/:id/complete`, `DELETE /api/meetings/uploads/:id`).
  - Validate space access (defaults to Personal space), file extension, chunk size/ordering, open upload limit, and `keepAudio` availability.
  - Probe with `ffprobe` (rejecting files with no audio track with `400 bad_request`), extract 16 kHz mono PCM16 LE with `ffmpeg`, and transcribe via `MeetingRetranscriber` (`track: 'them'` for Deepgram Nova-3 diarization).
  - Commit standard meeting note (General template, title stripped of file extension, `duration_min` from extracted audio), `.transcript.md`, and `.hearth/meetings/raw/<id>.md` in one `meetings: capture "<title>"` commit.
  - If `keepAudio` is checked and an `AudioStore` is configured, upload the extracted WAV and commit the `.hearth/meetings/audio/<id>.yaml` pointer; always remove temp upload and PCM files in `finally`.
- **R2 — Transcribe directly from Files (`POST /api/meetings/transcribe-file`, `files/service.ts`):**
  - Accepts `{ space, id, tz? }`, verifies caller access to `space` and file existence via `Files`, validates extension and size ≤ 500 MB, streams bytes to a temporary file without touching the original file in Files, runs the same extraction & transcription pipeline, and saves the new meeting note in `space` (with `keepAudio: false` since the source file remains in Files).
- **R3 — Web UI & Demo parity (`MeetingsHome.tsx`, `UploadRecordingDialog.tsx`, `FilesPage.tsx`, `mocks/`):**
  - **Meetings** header gets **Upload recording** button opening a modal with drag-and-drop / file picker, editable title, space selector (Personal / Team), optional **Keep audio** checkbox, chunked upload & transcription progress, and abort/cancel support. Opens the created note with `state: { enhance: true }`.
  - **Files** row `⋯` menu and open-file dialog get **Transcribe as meeting note** for supported audio/video files (when online), navigating straight to the created note with `state: { enhance: true }`.
  - Full MSW mock parity in `fakeMeetings.ts` & `meetingHandlers.ts` for `demo.hotsauce.work`.

## Verification
- Server unit tests (`uploads.test.ts`): chunked upload happy path, `keepAudio` pointer upload, temp file cleanup on success and failure, no-audio-track refusal, bad extension / >500 MB / wrong-owner / out-of-order chunk / unconfigured transcriber refusals, and `transcribeFile` leaving the original file untouched.
- Server integration tests (`meetings.test.ts`): full HTTP chunked upload → complete → enhance flow and `POST /api/meetings/transcribe-file` from Files.
- Web tests (`MeetingsHome.test.tsx`, Files menu test) + Playwright E2E spec verifying both **Upload recording** and **Transcribe as meeting note**.
