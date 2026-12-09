# Plan: a better offline speech model for the Mac app

## Status

- Slice 1 (Mac app runs the model, web shows Download): in progress, branch
  `claude/project-thread-wbit46`.
- Slice 2 (both engines measured on the same clips on a Mac runner): in progress, same branch.
- Slice 3 (offer the download on Today and in first-run setup, Morgan 2026-12-09): in progress,
  same branch.

## Why

With no connection, or with "On this Mac only", the Mac app writes dictations up with Apple's
built-in speech recognition (`docs/PLAN-offline.md` step A2). It is the weakest part of Dictate.
Open models now beat it by a wide margin and run on a Mac's Neural Engine in well under a second
per dictation. The idea came from Superwhisper, which ships Parakeet and Cohere models offline;
no Superwhisper code is used.

## Decisions (proposed 2026-12-09, defaults while Morgan answers)

1. The model is **Cohere Transcribe 2 Nano** (450M parameters, Apache-2.0, released 2026-12-07):
   5.8% average English error on the Open ASR Leaderboard against 7.0% for Parakeet TDT v3,
   14 languages. It runs through **FluidAudio** (Apache-2.0) with its TTS, diarization and NeMo
   text-processing traits off, so no GPL-derived data or prebuilt binary ships.
2. It is not in the app download. Dictate → Models in the Mac app offers **Download** (about
   530 MB) with progress, Cancel and Remove. Until it is installed, or on an Intel Mac, Apple's
   speech works as before.
3. Members on "On this Mac only" get it for every dictation.
4. It writes **clean** transcripts (no "uh", no repeated words).
5. Mac only. The browser is unchanged.
6. Files come straight from Hugging Face (`FluidInference/cohere-transcribe-2.0-nano-coreml`),
   pinned to one revision, every file checked against its SHA-256 before it is used.

## Requirements

Slice 1:

- **R1** The app knows the model's files: their paths, sizes and SHA-256 at one pinned revision
  (DictateCore `OfflineSpeechModel`), about 530 MB in all.
- **R2** Download fetches every file into a partial folder, checks each file's size and SHA-256,
  and only then moves the folder into place. A file that fails the check fails the download and
  leaves nothing installed. Cancel stops it and deletes the partial folder. Remove deletes the
  installed model.
- **R3** A model counts as installed only when its folder holds every file at its size
  (checked at launch, cheap; the hash was checked at download).
- **R4** The engine for an on-device dictation: the model when it is installed and the Mac is
  Apple Silicon, else Apple's speech. If the model fails on a dictation, Apple's speech writes it
  up instead, so a dictation is never lost to the new engine. The app loads the model a few
  seconds after launch and right after a download; a dictation that arrives while it is still
  loading goes to Apple's speech rather than wait.
- **R5** The model is given the Mac's language when it is one of its 14, else it detects the
  language itself. It writes clean transcripts.
- **R6** The page asks the Mac about the model through `hotsauceSpeechModel.postMessage`:
  `{type:'get'}`, `{type:'download'}`, `{type:'cancel'}`, `{type:'remove'}`; every answer is the
  state: `{state:'absent'|'downloading'|'installed'|'failed'|'unsupported', received, total,
  name, error}`. Parsing is strict on both sides; anything else is no request.
- **R7** In the Mac app, Dictate → Models shows "Offline speech on this Mac" with the model's
  name, size and state, and Download (with progress and Cancel), Remove, or Try again. In a
  browser, or in a Mac app that predates it, the section is absent.
- **R8** The models line names the offline model as "Cohere Transcribe 2 Nano or Apple, on the
  Mac" and the On this Mac only choice says it is downloaded once.
- **R9** The probe (`--on-device-file`) takes `--engine apple|model` and `--model-dir`, so a
  runner can write the same clip up with either engine.
- **R10** The live demo's Dictate page still renders (it has no Mac bridge, so no section).

Slice 2:

- **R11** A Mac CI job downloads the model, writes up the same clips with both engines, and
  reports each one's word error rate and time. The switch is kept only if the model wins.

Slice 3 (Morgan, 2026-12-09: "add an option to download the new model on Today + during
onboarding"):

- **R12** Today, inside the Mac app only, shows a "Better offline dictation" card with Download
  (size) while the model is absent, Try again after a failed download, progress and Cancel while it downloads, and "Ready"
  once a download started there finishes. It isn't shown in a browser, on an Intel Mac, once the
  model is on the Mac, or after the member closes it (remembered on that Mac).
- **R13** The Mac app's first-run setup ends with the same offer (Download, progress, Cancel,
  Try again, Ready), only on Apple silicon and only until the model is on the Mac. The download
  keeps going after the window closes.

## Not now

- The browser (a 500 MB model in a tab is slow and is evicted without warning).
- The full Cohere Transcribe 2 (4 GB) or a model picker.
- Word timestamps.
