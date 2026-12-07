# Import PowerPoint decks into Present

## Status

Built (2026-12-05). Every requirement has a test: `crates/office/src/tests.rs` (the reader),
`apps/web/src/lib/office/*.test.ts` (the doc it makes, the module's checksum) and
`e2e/import.spec.ts` (import, then Present). The Mac app needs no change: it runs the same web
page, its file panel takes any file, and drops reach the page.

## Why

Teams arrive with decks made in PowerPoint. Present (docs/PLAN-slides.md) shows any doc as slides,
and the owner decided slides stay an ordinary Doc rather than a PowerPoint editor. So a `.pptx`
comes in as a slides Doc: editable, searchable, versioned, readable by Ask.

## How it works

`crates/office` is a small Rust crate around craft-pptx from
[storytold/craft-libs](https://github.com/storytold/craft-libs) (MIT OR Apache-2.0, used under
MIT, pinned to one commit). It turns a file into plain JSON: each shown slide's title, text
(paragraphs with list kind, level, bold, italic, links), pictures, tables, charts (title,
categories, series) and speaker notes, plus the pictures' bytes. `scripts/build-office-wasm.sh`
builds it to WebAssembly once and commits `apps/web/src/lib/office/office.wasm` with a manifest
(craft-libs commit and checksum); CI never builds Rust, and a test fails if the module and the
pinned commit disagree.

The module has one entry, `office_read(kind, bytes)`. PowerPoint is kind 1. Spreadsheets (.xls,
.xlsb, .ods into Tables) and word-processing files (.doc, .odt, .rtf, password-protected Office
files into Docs) are later kinds of the same call, from craft-xls, craft-ods, craft-wordmodel,
craft-rtf, craft-odf and craft-offcrypto.

The web app loads the module (about 400 KB over the wire) only when someone imports a deck.
`lib/office/deck.ts` writes the Doc: the first slide's title is the doc's `#` title (the file
name when it has none), every other slide starts with its title as `##`, slides are split by
`---`, text keeps its bullets and numbering, pictures are uploaded like a Word file's, tables stay
tables, a chart becomes a table of its numbers under its title, and notes go after `Notes:`. Text
that Markdown would read as a list, heading, new slide or notes is escaped.

## Requirements

1. R1. Docs' import (the button and dropping files onto a folder) takes `.pptx`, `.ppsx` and
   `.potx`, in the browser and the Mac app.
2. R2. Each slide shown in PowerPoint becomes one slide of the doc, in order; hidden slides, and
   slides the file lists but that can't be read, are left out and counted.
3. R3. A slide's title, text (bullets, numbering, levels, bold, italic, links), pictures, tables
   and charts (as tables) come through; date, footer and slide-number boxes don't.
4. R4. Speaker notes come in under `Notes:`; the audience never sees them.
5. R5. Text from a slide (body, alt text, chart labels) never starts a new slide or the notes,
   whatever it says, and a list never turns into a code block. Bullets follow the slide's layout
   and master.
6. R6. After the import the doc opens and says "Imported N slides. Press Present to show them.",
   counting what Present will show and naming any slides left out.
7. R7. A file that isn't a deck gives a message, not a crash; an old `.ppt` asks for `.pptx`.
8. R8. The reader is built from the pinned craft-libs commit; its third-party code is all
   MIT/Apache-style (checked 2026-12-05).
9. R9. Help, the README and the landing page say so, and importing works in the live demo.
10. R10. Files over 200 MB are refused with a message (the reader works in 32-bit memory).

## Out of scope

Exporting to PowerPoint, keeping slide layouts, colours or animations, and old binary `.ppt`
files (craft-libs has a reader; a later kind).
