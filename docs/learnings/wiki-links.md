# Double-bracket links

- **Keep the brackets in the text.** Turning `[[Name]]` into an ordinary relative link on save looked tidier, but a link to a person or a clip has no path, and a page not written yet has nothing to point at. Resolving when shown, per reader, solves both and keeps permissions right.
- **The answer depends on who reads.** The same name can mean different things to two members, so nothing resolved is stored in the text or the index. The index keeps only what was written; a catalog built per member says what it opens.
- **A click now opens a link in the editor.** It opens on mouse up, so a drag can still select. Tests must send both events, on a line that isn't being edited.
- **The autocomplete popup ignores Enter for its first 75 ms.** Browser tests click the option instead. Enter in a hand-typed `[[name]]` steps out of the link rather than splitting it.
- **Click the editor before typing in a browser test.** Without focus, letters are app shortcuts: a test that forgot made a new doc.
- **Moves search the text first.** A move finds candidate files with `git grep`; matching any case everywhere also hit the moved file's own heading, so only the part after `[[` ignores case.
- **Pure logic goes in `@hotsauce/format`.** The demo answers links with the same code as the server. Build that package before testing the server or the web app, or they see the old one.
