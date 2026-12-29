# Double-bracket links

- **Keep the brackets in the text.** Turning `[[Name]]` into an ordinary relative link on save looked tidier, but a link to a person or a clip has no path, and a page not written yet has nothing to point at. Resolving when shown, per reader, solves both and keeps permissions right.
- **The answer depends on who reads.** The same name can mean different things to two members, so nothing resolved is stored in the text or the index. The index keeps only what was written; a catalog built per member says what it opens.
- **A click now opens a link in the editor.** It opens on mouse up, so a drag can still select. Tests must send both events, on a line that isn't being edited.
- **The autocomplete popup ignores Enter for its first 75 ms.** Browser tests click the option instead. Enter in a hand-typed `[[name]]` steps out of the link rather than splitting it.
- **Click the editor before typing in a browser test.** Without focus, letters are app shortcuts: a test that forgot made a new doc.
- **Moves search the text first.** A move finds candidate files with `git grep`; matching any case everywhere also hit the moved file's own heading, so only the part after `[[` ignores case.
- **Pure logic goes in `@hotsauce/format`.** The demo answers links with the same code as the server. Build that package before testing the server or the web app, or they see the old one.
- **A title can hold a link.** `# [[ben/docs/deal|Acme]] notes` put a personal path in the title, the file name and a public shared page. Anything that reads a title goes through `plainWikiLinks`.
- **A name in a sentence isn't always a word.** Offering "Link" for "acme" inside `ben@acme.com` or `files/acme-deck.pdf` would break the address, so mentions skip anything that looks like part of one.
- **Never write on a click.** Choosing between two matches saves the choice in the page, except when that would put a personal path in a team page.
- **Follow every kind of link in a browser, not only docs.** The journeys clicked a doc, a missing
  name and a mention, so a person's link shipped to review opening a dead page. The Markdown parser
  also reads `[[people/ben@acme.test|Ben]]` as `[...]` around an email address and drew a second
  link over ours. A person and a clip have no file, so nothing keyed on `.md` paths works for them.
- **Two layers beat a rich editor for small boxes.** A task's title and a sticky note keep a plain input, with the same words drawn over it as links while it isn't focused. The two must share every class that affects wrapping, or the text jumps on focus.
- **Set the cursor in a layout effect.** After a pick, setting it on the next frame let a fast typist's letters land in the wrong place.
- **Anything rebuilt from its title needs the raw title.** Ramble compares a line with the task it became; showing plain words there broke the match. Strip links where a title is drawn, not where it is stored or compared.
- **A click in the middle of a box can hit a link.** Playwright then waits until the test times out, which looks like a hang. Pass a `position`, and read the log with `DEBUG=pw:api`.
- **Ask at the end as well as at the pick.** "Is this personal link all right here?" was asked when a link was picked, but `+sam` typed afterwards sends the task to Team. Check the text again when it is sent or moved.
- **Text that changes space needs its paths to name the old one.** Docs did; tasks, notes and a meeting's to-dos had their own copy code and silently opened the other space's file of the same name.
- **A hook that returns a new object each draw mustn't be an effect's dependency.** The picker asked again and jumped to its first choice on every autosave.
- **A preview is the page it shows.** Its links are read from that page's space, and `[[#heading]]` in it is a heading over there; reusing the openers of the page underneath opened the wrong file.
- **A React page inside the editor needs its own white space.** The editor keeps every line break, so a reading view put in it grew gaps between its paragraphs until the embed set `white-space: normal`. Component tests can't see that; a screenshot did.
- **Settle a graph before drawing it.** Running the layout for a quarter of a second first means it opens nearly still instead of exploding outward, and keeping the whole of it in view until someone moves it saves a "where did it go".
- **Names are what clutter a graph.** Draw them best-joined first and skip any that would overlap one already there.
- **A canvas says nothing to the keyboard or a screen reader.** The graph's search box lists what it finds as plain links, which is also what the tests open.
- **A function made while drawing can undo a whole subtree.** The reading view builds its parts from what it is given, so one new arrow function made React throw away everything inside an embed and load nested ones again, on every keystroke. Test that a redraw keeps the same elements.
- **A test that fails only sometimes is worth ten minutes.** Two did here: one typed before the editor had appeared, one typed while the page was still moving the keyboard back to a button (`requestAnimationFrame`). Wait for the thing the page does, and the test checks more than it did.
