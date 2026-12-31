// Generated from docs/ui-guide/*.md and the keyboard catalog by
// apps/web/src/guide/uiGuide.test.ts. Don't edit: change the guide, then run
//   UPDATE_UI_GUIDE=1 pnpm exec vitest run --project web apps/web/src/guide/uiGuide.test.ts

import type { GuideFileData } from './index.js'

export const GUIDE_FILES: GuideFileData[] = [
  {
    slug: 'overview',
    title: 'Overview',
    about:
      'How Hotsauce is laid out, how undo, trash and history work, and what changes when Ask does it for you.',
    help: 'https://hotsauce.work/help/getting-started.html',
    intro:
      'Hotsauce is one suite with many apps. This guide says where each thing is and which button does it. Names in **bold** are the exact words on the screen. On a Mac, keys show as ⌘ and ⌥; on Windows they are Ctrl and Alt.',
    sections: [
      {
        heading: 'Find your way around',
        body: '1. The left bar holds your pinned apps. Rest the pointer on one to see its name and shortcut. While a meeting is actively recording (or paused), a highlighted live meeting button stays pinned right under the logo at the top of the left bar so one click always takes you back to it.\n2. The grid button near the bottom of the left bar opens All apps. Type a few letters and press Enter to open one. **Edit pins** changes what is on the bar.\n3. Your initials or photo at the bottom of the left bar open the account menu: **Settings**, **What’s new**, help, **Take the tour**, **Keyboard shortcuts**, **Send feedback**, **Get the Mac app**, System, light or dark, and music.\n4. The pepper above All apps is just for company. Widen the bar (click the logo at the top) and he stands bigger and dances now and then. Turn him off in Settings → Appearance.\n5. On a phone, the bar at the bottom holds a few apps and Apps opens the rest. At the top of each page, **More** (the three dots) holds what a computer shows in the top bar, such as Share, Download, History and Delete.',
      },
      {
        heading: 'Search and jump anywhere',
        body: '- {key:global.commandK} opens the command menu: type a doc, meeting, task or setting and press Enter. Type a question and choose Ask the assistant.\n- Search finds things by meaning as well as by words. Results that contain your words come first, then results about the same thing in other words, so “hiring” also finds a doc about recruiting an engineer.\n- {key:global.search} searches the app you are in. {key:global.help} lists every shortcut.\n- {key:global.create} makes something new in the app you are in (a doc in Docs, a task in Tasks).\n- {key:global.sidebar} shows or hides the sidebar. {key:global.close} closes a dialog, menu or panel.\n- Go to an app with g then a letter: {key:go.today} Today, {key:go.for-you} For you, {key:go.docs} Docs, {key:go.meetings} Meetings, {key:go.tasks} Tasks, {key:go.notes} Notes, {key:go.dictate} Dictate, {key:go.clips} Clips, {key:go.checkins} Check-ins, {key:go.boards} Boards, {key:go.people} People, {key:go.files} Files, {key:go.forms} Forms, {key:go.sign} Sign, {key:go.tables} Tables, {key:go.links} Links, {key:go.briefcast} Briefcast and {key:go.settings} Settings.\n- In any list, {key:list.next} and {key:list.previous} move down and up, and {key:list.open} opens the item.\n- Single-key shortcuts can be turned off in [Settings](/settings) under Keyboard.',
      },
      {
        heading: 'Team space and your own space',
        body: 'Most apps have two places: **Team**, shared with everyone in your organization, and **Personal**, only for you (admins can’t open it either). Each app says how to move a thing from one to the other; for a doc it is **Share to team…**, for a note or link **Move to Team** or **Make private**, for a task the Space field.',
      },
      {
        heading: 'Undo, trash and history',
        body: '- Everything you write is saved with its full history. Nothing is lost when you change it.\n- Deleting a doc, task, table, form, file or check-in moves it to the space’s trash folder. It is gone from the lists but stays in the history.\n- Notes have their own [Trash](/notes/trash) with **Restore**. Notes there are deleted for good after 30 days.\n- Clips are the exception: deleting a clip can’t be undone.\n- For a doc or meeting note, **History** at the top of the page lists every saved version; pick one and press Restore to go back to it.',
      },
      {
        heading: 'Send feedback',
        body: '1. Click your initials or photo at the bottom of the left bar → **Help and feedback** → **Send feedback**. In the Mac app it is also under Help.\n2. Pick Something’s broken or I have an idea, write it, and press **Send**. If it needs more detail you get a quick question first.\n3. Under the form, **Everyone** lists what the whole team has sent, with who sent it and where it stands. **Yours** shows only your own. When the team asks you a question, answer it in the box under your item.\n4. If your admin set one up, **Open the feedback board** at the top opens the team’s board in a new window (in the Mac app, in your browser).',
      },
      {
        heading: 'Troubleshooting',
        body: '### Where did my deleted note go?\n\n1. A note (in Notes) goes to [Trash](/notes/trash), in the Notes sidebar, for 30 days.\n2. Open Trash → find the note → **Restore**. It goes back to the notes list where it was.\n3. A deleted doc, task, table, form or file goes to its space’s trash folder. There is no Trash screen for these yet: ask Ask (press {key:global.assistant}) “restore the doc I deleted called …” and it brings it back to the folder it was in, with Undo.\n\n### How do I undo?\n\n1. While typing in a doc or meeting note, press {key:docs.undo}; {key:docs.redo} redoes.\n2. Just ticked off a task? Press Undo on the message at the bottom of the screen.\n3. Want an older version of a doc or meeting note? Open it → **History** → pick a version → Restore.\n4. Something Ask changed? Press Undo under its answer in the Ask panel.\n\n### Where is the history of a file?\n\n1. Open the doc or meeting note.\n2. Press **History** at the top (on a phone, **More** → **History**).\n3. Pick a version to see it, then Restore to go back to it. Restoring makes a new version, so nothing is lost.\n4. For any other file, ask Ask “show me the history of …”.\n\n### I can’t find a button\n\n1. On a phone, look under **More** (the three dots) at the top of the page.\n2. Press {key:global.commandK} and type what you want to do.\n3. Ask Ask how to do it: press {key:global.assistant} and type “how do I …”.',
      },
      {
        heading: 'When Ask does it for you',
        body: 'Ask (press {key:global.assistant}) can do most of what this guide describes. The differences from doing it yourself:\n\n- Making or changing a doc, task or note happens at once, with Undo under the answer.\n- Deleting a file, moving a file, turning on a read-only link and publishing a page always wait for you to press **Confirm** in the Ask panel. Nothing happens until you do.\n- Ask can delete a meeting note and bring back any deleted file, which the screens can’t do yet.\n- Ask acts as you: it can only see and change what you can, and every change is saved in history under your name.',
      },
    ],
  },
  {
    slug: 'today',
    title: 'Today',
    about: 'Today, the home page, with Needs you, meetings, tasks and weather.',
    help: 'https://hotsauce.work/help/today.html',
    intro: 'Today is your home page: what needs you, your meetings, what’s due and the weather.',
    sections: [
      {
        heading: 'Find Today',
        body: 'Click Today at the top of the left bar, or press {key:go.today}. It opens [Today](/today).',
      },
      {
        heading: 'Clear Needs you',
        body: '1. Click a line in Needs you to open it.\n2. Press Done to take it off (a task is ticked off). Undo appears for a moment.\n3. Press Later → **Tomorrow at 9 AM** or **Next Monday at 9 AM** to hide it until then.\n4. Clear all clears the line about what teammates did this week.',
      },
      {
        heading: 'Nudge someone who hasn’t replied',
        body: 'When you @mention a teammate, or assign them a task, and they haven’t replied in 3 workdays, it comes back in Needs you as “Waiting on …”. A task with a due date comes back once the date has passed.\n\n1. Press **Nudge** on that line. It adds a polite comment that mentions them, so they get a notification.\n2. Or press Done to stop waiting on it, or Later to hide it until 9 AM tomorrow or next Monday.\n\nTo see everything waiting both ways, ask Ask “Who’s waiting on me?” (it’s a built-in recipe).',
      },
      {
        heading: 'Add a task for today',
        body: 'Use the box in the tasks tile (Add a task for today), or press {key:tasks.quickAdd}.',
      },
      {
        heading: 'Make Today yours',
        body: '1. Press Edit Today at the bottom.\n2. Add tiles, drag them to move them, remove the ones you don’t use, then Done. Your layout follows you to every device.',
      },
      {
        heading: 'Weather',
        body: 'Press Show weather, then **Use my location** or **Use a city…**. Click the temperature for the forecast; the same menu has **Hide weather**.',
      },
      {
        heading: "What you can't do here",
        body: 'Today shows things from the other apps; you share, rename, move, delete or restore them in their own app. Remove a tile with Edit Today, and bring back Getting started from Settings.',
      },
    ],
  },
  {
    slug: 'for-you',
    title: 'For you',
    about: 'For you, the list of places a teammate @mentioned you.',
    help: 'https://hotsauce.work/help/comments.html',
    intro: 'For you lists every comment where a teammate @mentioned you, newest first.',
    sections: [
      {
        heading: 'Find For you',
        body: 'Click For you in the left bar, right under Today, or press {key:go.for-you}. It opens [For you](/for-you).',
      },
      {
        heading: 'Open a mention',
        body: 'Click it to open the doc, meeting note or task at that comment.',
      },
      {
        heading: 'Take a mention off the list',
        body: 'Press Done. Undo puts it back. Later hides it until 9 AM tomorrow or next Monday.',
      },
      {
        heading: 'Send a mention',
        body: 'In a team doc, meeting note or task, write a comment (or press the mic button beside Comment to dictate live in grey at the cursor), type @ and a name, pick the person and press Comment. Type `[[` and a name to link to a page, meeting, task or person.',
      },
      {
        heading: 'Write a reply in your own voice',
        body: '1. In any comment box, jot a few points, like “thurs works, bring the deck”.\n2. Press **Write it out**. The points become a full reply written the way you write, from your agent brief and your own recent comments. It only says what your points say.\n3. Read it and change anything, then press Comment. Nothing is sent until you do. **Undo** puts your points back.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t rename, move, delete or restore a mention from For you: Done takes it off the list and Undo puts it back. Edit or delete a comment where it was written.',
      },
    ],
  },
  {
    slug: 'docs',
    title: 'Docs',
    about: 'Write and organize documents in Docs.',
    help: 'https://hotsauce.work/help/docs.html',
    intro: 'Docs are documents written in Markdown, in the team space or your own.',
    sections: [
      {
        heading: 'Find Docs',
        body: '1. Click Docs in the left bar, or press {key:go.docs}. It opens [Docs](/docs).\n2. The sidebar shows the **Space** switcher, Search docs and meetings, Pages, Starred, Recent and the folder tree.',
      },
      {
        heading: 'Make a doc',
        body: '1. Press **New doc** at the top of the sidebar, or press {key:global.create}.\n2. To pick where it goes, hover a folder in the sidebar → its ⋯ (Actions for …) → **New doc**.\n3. Type a title on the first line. The file is named after it.',
      },
      {
        heading: 'Rename a doc',
        body: '1. In the sidebar, right-click the doc (or hover it and press ⋯) → **Rename** → type the new name → Enter.\n2. Or change the title on the doc’s first line. A bar offers to rename the file to match; press **Keep the file name** to leave it.',
      },
      {
        heading: 'Move a doc to another folder',
        body: "1. In the sidebar, right-click the doc → **Move to…** → pick the folder → Move here.\n2. The folder isn't there yet? Press **New folder** at the bottom of the picker, type a name, then Enter. It's made inside the folder shown and opened, so Move here puts the doc straight in it.\n3. Or drag the doc onto a folder in the sidebar.",
      },
      {
        heading: 'Move a doc from Personal to Team',
        body: '1. Open the doc in your personal space.\n2. Press Share at the top → **Share to team…** → pick a team folder → Share to this folder. **New folder** in the picker makes a team folder first if you need one.\n3. It moves to the team space. Links to it keep working.',
      },
      {
        heading: 'Delete a doc',
        body: '1. In the sidebar, right-click the doc (or hover it → ⋯) → **Delete**.\n2. Press Move to trash.\n3. It goes to the space’s trash folder and stays in the history.',
      },
      {
        heading: 'Restore a deleted doc',
        body: 'There is no Trash screen for docs yet. Press {key:global.assistant} and ask “bring back the doc I deleted called …”. Ask restores it to the folder it was in, and Undo appears under the answer.',
      },
      {
        heading: 'See what changed since you last looked',
        body: '1. Open the doc. If teammates (or an AI tool working for you) changed it since you last opened it, a strip at the top says who, when and how many edits, with a two-line summary when AI is set up.\n2. **See changes** shows the lines they added and removed. × hides the strip until the next change.\n3. Your own edits never show here, and the first time you open a doc there is nothing to compare yet.\n4. Under a team doc, a conversation with more than 8 comments starts with a short summary, and a "New since your last visit" line marks where the comments you haven\'t seen begin.',
      },
      {
        heading: 'Get back an older version',
        body: '1. Open the doc → **History** at the top (on a phone, **More** → **History**).\n2. Pick a version, then Restore. This adds a new version, so nothing is lost.\n3. **Save version** at the top names the current version so it is easy to find later.',
      },
      {
        heading: 'Share a doc',
        body: '1. Open the doc → Share at the top.\n2. **Copy link** copies a link for people in your organization.\n3. **Share read-only link** → choose who can open it (People in your organization or Anyone with the link) and when the link ends → Make link and copy.\n4. Later, from the same menu: **Copy read-only link** or **Turn off read-only link**; once a link has ended, **Make a new read-only link**.\n5. **Copy as markdown** and **Copy as rich text** copy the text to paste elsewhere.',
      },
      {
        heading: 'Download as Word, PDF or PowerPoint',
        body: '1. While online, open the doc → Share → **Download as Word**, **Download as PDF** or **Download as PowerPoint**.\n2. In the Mac app, File → Export… does Word and PDF.',
      },
      {
        heading: 'Present a doc as slides',
        body: '1. Put `---` on its own line between slides. Leave a blank line before it so it doesn’t underline the previous paragraph. Without separators, each `##` heading starts a slide.\n2. Choose **Present** at the top (on a phone, **More** → **Present**). Press Escape to stop.\n3. While online, Share → **Download as PowerPoint** (or {key:global.commandK} → Download slides as PowerPoint) saves an editable `.pptx` deck with your speaker notes.',
      },
      {
        heading: 'Folders',
        body: '1. **New folder** at the top of the sidebar, or a folder’s ⋯ → **New folder**.\n2. Rename, move or delete a folder from its ⋯, like a doc.\n3. **Import here…** on a folder’s ⋯ brings in Markdown, Word (`.docx`, `.doc`), PowerPoint (`.pptx`, `.ppt`), OpenDocument (`.odt`), RTF, HTML or text files from your computer. **Import from Google Drive…** (or the Google Drive icon at the top of the sidebar) imports Google Docs, Slides, Word or PowerPoint files directly from Google Drive. You can also drop files on the sidebar.\n4. Enter the password in your browser for protected Word, `.pptx` or `.odt` files. Save a protected `.ppt` as `.pptx` in PowerPoint first. The new doc follows the space’s access rules.',
      },
      {
        heading: 'Attach a file and star a doc',
        body: '- **Attach a file** at the top adds a picture or file into the doc.\n- Add to Starred puts it in Starred in the sidebar.',
      },
      {
        heading: 'Link to a person, page or file',
        body: "1. In a doc or a meeting note (also while it records), type {key:docs.wikilink} and start typing a name: a person, meeting, doc, task, note, board, table, file, saved link or clip.\n2. Pick one, or keep typing the name and close with `]]`. A name typed by hand is a link too when it matches one thing.\n3. Click a link to open it; Cmd-click (Ctrl-click on Windows) opens it in a new tab. On the line you're editing, a click places the cursor instead.\n4. A faded link has no page yet. Click it to make a doc with that name. If several things share the name, a click asks which one.\n\nTo link to one heading, type `#` inside the brackets after the page's name and pick it: `[[Q4 plan#Budget]]`. On a computer, rest the pointer on a link to see the start of what it opens.\n\nTo show a page inside another, type `![[` on a line of its own and pick the page, or add `#` to show just one of its sections. When you leave the line, the page's text appears there and stays up to date. Click its title to open it. A long page is cut short here; open it to read the rest.\n\nThe same links work in a task's title and notes, a sticky note or checklist line, and a comment. There, the brackets turn into a link when you leave the box.\n\nLinking to something in your Personal space from a team page asks first: the team sees its name, but only you can open it. Links keep working when things are renamed or moved.",
      },
      {
        heading: 'See what links to a page',
        body: '1. Scroll to the bottom of any doc, meeting note, person, task, note, board, table, file, saved link or clip.\n2. **Linked mentions** lists the pages, tasks, notes and comments that link to it, with the words around each link.\n3. Open **Unlinked mentions** for pages that say its name without a link, and press **Link** to turn one into a link.\n\nNothing shows when nobody mentions it. You only see pages you can open.',
      },
      {
        heading: 'See how pages link together',
        body: '1. In Docs, choose **Graph** in the sidebar, or press {key:global.commandK} and type "graph". Each dot is something you can open and each line is a link. Bigger dots have more links.\n2. Rest the pointer on a dot to see what it links to. Click it to open it. Drag a dot to move it, drag the space between dots to look around, and scroll (or pinch) to zoom. **Show everything** fits it all in view again.\n3. Type in **Find a page**, choose a space, press a kind (Docs, Meetings, People…) to hide it, or untick **Pages with no links**.\n4. To see only what is near one page, press **Graph around this page** at the top of a doc or meeting note (on a phone, **More** → **Graph around this page**; on a tablet or in a narrow window, press {key:global.commandK} and type "graph"), or **See it in the graph** under its mentions. Choose 1, 2 or 3 links away. **Show every page** goes back to the whole graph.',
      },
      {
        heading: 'Spelling and grammar',
        body: '1. Docs checks spelling and basic grammar in your browser, skipping code, frontmatter and link addresses. Once Hotsauce finishes loading its dictionary online, checking works offline with any personal and team word lists saved on this device.\n2. Click or tap an underlined word to pick a suggestion, ignore it for this session, or **Add to word list**.\n3. Open **Properties** at the top (on a phone, **More** → **Properties**) or press {key:global.commandK} to switch English dialect (US, UK, Canada, Australia) or turn checking off.',
      },
      {
        heading: 'Write faster',
        body: '- {key:docs.bold} bold, {key:docs.italic} italic, {key:docs.strike} strikethrough, {key:docs.code} inline code.\n- {key:docs.link} makes the selected text a link. Typing {key:docs.wikilink} links to anything in Hotsauce.\n- {key:docs.heading} headings 1 to 3; {key:docs.paragraph} plain text.\n- {key:docs.bullets} bullets, {key:docs.numbered} numbered list, {key:docs.checklist} checklist; {key:docs.tick} ticks the item.\n- {key:docs.find} finds in the doc. {key:docs.undo} undo, {key:docs.redo} redo.',
      },
    ],
  },
  {
    slug: 'meetings',
    title: 'Meetings',
    about: 'Take meeting notes, file them in folders and share them in Meetings.',
    help: 'https://hotsauce.work/help/meetings.html',
    intro: 'Meetings records calls, writes up the notes and keeps them with your calendar.',
    sections: [
      {
        heading: 'Find Meetings',
        body: '1. Click Meetings in the left bar, or press {key:go.meetings}. It opens [Meetings](/meetings).\n2. The sidebar has New meeting, All meetings, [Ask across meetings](/meetings/ask), [Agent brief](/meetings/brief), [Year in review](/meetings/recap), [Booking links](/meetings/booking), [Upload audio](/meetings/upload), [Chrome extension](/meetings/extension), [Import from Granola](/meetings/import), Recent and Folders.\n3. Meetings opens on **Coming up** (your next calendar meetings). Scroll up to browse saved past meeting notes in order (press **Load older meetings** at the top for earlier history, or **Today** to jump back). Search and the space, person, company and folder filters stay pinned at the top.',
      },
      {
        heading: 'Start a meeting note',
        body: '1. Press New meeting in the sidebar, or open [New meeting](/meetings/start).\n2. Pick a template, then Start recording. Type your own notes beside the transcript.\n3. If you switch to another app or meeting while recording, a highlighted live meeting button stays pinned at the top of the left bar (and a banner runs across the top of the screen) so one click takes you straight back to the active recording.\n4. Press **Pause** ({key:recording.pause}) to hold the whole recording, or **Mute mic** ({key:recording.muteMic}) on a two-sided call (Mac app or Meet tab) to silence only your microphone while keeping the other side of the call transcribing.\n5. Press Stop when the call ends. The written notes appear about a minute later.\n6. In a Google Meet call, use the Chrome extension; on a Mac, the Mac app shows a top-right card a minute before calendar meetings (**Join & take notes** or **Notes only**) and offers Take notes when any call starts.',
      },
      {
        heading: 'Upload a recording',
        body: '1. Open [Meetings](/meetings) and press **Upload recording** in the top bar.\n2. Pick or drop an audio or video file (M4A, MP3, WAV, OGG, WebM, MP4 or MOV, up to 500 MB), check the title and space, and press **Transcribe**. Select a destination if your personal space is unavailable.\n3. Hotsauce extracts the audio, transcribes it with separate speaker labels, opens the new meeting note and writes up the summary automatically.\n4. For recordings already kept in Files, open the file’s ⋯ menu (or the open file) and press **Transcribe as meeting note**; the original file stays untouched in Files.',
      },
      {
        heading: 'Link to people, docs and other meetings in your notes',
        body: 'Type {key:docs.wikilink} in your notes, during the call or after, and pick a person, meeting, doc, task or file. The links stay when Hotsauce writes up the notes. At the bottom of a meeting note, **Linked mentions** lists what links to it.',
      },
      {
        heading: 'Rename a meeting while it records',
        body: "1. Click the meeting's title at the top of the live page (it has a small pencil beside it).\n2. Type the new name and press Enter, or click away. Escape keeps the old name.\n3. The saved meeting note, its file name, the browser tab and the Mac app's window all take the new name. A meeting that has stopped is renamed from its note instead.",
      },
      {
        heading: 'Watch the live transcript',
        body: "1. While a meeting records, press **Transcript** under the meeting's title, or press {key:recording.transcript}. The whole transcript so far shows in place of your notes, grouped by who spoke, with the time each person started.\n2. Your own lines are labelled with your name's mic; the call's side is Speaker 1, Speaker 2 when voices are told apart, or Call audio.\n3. The search button finds words in it; the copy button copies it all.\n4. Press **Notes** to go back to typing. On the Notes view, the latest line said sits at the bottom; click it to open the transcript.\n5. In the Mac app, View → Show Transcript does the same.",
      },
      {
        heading: 'Use Live assist during a call',
        body: '1. While a meeting records, press **Live assist** at the top of the page, or press {key:recording.assist}. On a computer it opens a right-hand pane beside your notes or transcript; on a phone it opens the **Assist** tab.\n2. Live assist stays private to you and watches the live transcript, searching your workspace and the live web to surface drafted answers and relevant context cards (newest on top).\n3. Press **Answer last question** or type into the box at the foot of the pane to ask anything on demand.\n4. Press **Add to notes** on any card to drop it into your meeting notes, or **Dig deeper** for more detail. Cards disappear when the call ends unless you add them to your notes.\n5. To turn it on automatically for every call, open Settings → Meetings → **Live assist** and tick **Start Live assist automatically**. Turning it off during a call keeps it off for that meeting until you restart it. Speech from the gap stays out of Live assist.',
      },
      {
        heading: 'Rename a meeting note',
        body: 'Open the note and change its title at the top. The name in the list follows.',
      },
      {
        heading: 'Put a meeting note in a folder',
        body: '1. Open the note → **Move to folder** at the top → pick a folder.\n2. **New folder…** makes one; **Not in a folder** takes it out.\n3. In the Mac app, File → Move to Folder… does the same.\n4. A folder’s ⋯ in the sidebar has **Rename** and **Remove folder**. Removing a folder leaves its notes in place.',
      },
      {
        heading: 'Move a meeting note from Personal to Team',
        body: 'Open the note → Share at the top → **Share to team…** → pick a team folder → Share to this folder. **New folder** in the picker makes a team folder first if you need one.',
      },
      {
        heading: 'Share a meeting note',
        body: '1. Open the note → Share.\n2. **Copy link** for people in your organization, or **Share read-only link** for a link that can reach people outside.\n3. **Download as Word** or **Download as PDF** from the same menu.',
      },
      {
        heading: 'See what changed since you last looked',
        body: 'Open the note. If someone else changed it since you last opened it, a strip at the top says who and when; **See changes** shows the lines added and removed, and × hides it. Long comment threads under a team note start with a summary.',
      },
      {
        heading: 'Get back an older version',
        body: 'Open the note → **History** → pick a version → Restore.',
      },
      {
        heading: 'Continue recording a finished meeting',
        body: 'Open any finished meeting note or voice note → **Continue recording** → pick how Hotsauce should listen and press Start recording. New transcript lines append under a Resumed divider, any notes you type are added to your raw notes, and an unedited summary refreshes automatically when you press Stop (if you already edited the note, Hotsauce asks before replacing your edits). The recording stays in the original space. If no words come through, choose **Save with audio** when available to keep the new take, or **Save notes only** to discard its audio.',
      },
      {
        heading: 'Attach a voice note or unlinked recording to a meeting',
        body: 'Open any voice note or unlinked meeting note → **Attach to a meeting** → pick the calendar meeting. It gets the meeting’s title, attendees, and template, re-enhances with that meeting’s context, and counts as that meeting’s notes.',
      },
      {
        heading: 'Change the meeting a note belongs to',
        body: 'Open the note → **Change meeting** → pick the right calendar meeting. The title, attendees and heading switch to that meeting; what you typed and the transcript stay, and the summary is written again (if you edited it, Hotsauce asks first).',
      },
      {
        heading: 'Delete a meeting note',
        body: 'There is no Delete button for meeting notes yet. Press {key:global.assistant} and ask “delete the meeting note …”; Ask shows a Confirm button and moves it to the trash once you press it. A voice note (in Dictate → Voice notes) has its own Delete button.',
      },
      {
        heading: 'Restore a deleted meeting note',
        body: 'Ask Ask (press {key:global.assistant}) “bring back the meeting note I deleted called …”. It goes back where it was.',
      },
      {
        heading: 'Ask across your meetings',
        body: 'Open [Ask across meetings](/meetings/ask) and type a question, like “what did we decide about pricing?”. The answer links the meetings it used.',
      },
      {
        heading: 'Keep your agent brief up to date',
        body: "1. Open [Agent brief](/meetings/brief) from the Meetings sidebar. It's rewritten each night from your meetings and tasks.\n2. If neither you nor your AI tool reads it for 14 days, it stops being rewritten. Open the page (or let your AI tool read it) and it's written again that night.",
      },
      {
        heading: 'Upload an audio or video recording',
        body: "1. Open [Upload audio](/meetings/upload) from the Meetings sidebar.\n2. Drop in or choose an MP3, M4A, WAV, OGG, WebM, FLAC, AAC, MP4 or MOV file (up to 500 MB), pick Personal or Team and a template, then press **Transcribe & generate notes**. When your workspace can keep audio, tick or untick **Keep audio on the meeting note** (it starts at the workspace's default; kept audio is deleted 90 days after it was uploaded unless the server keeps it longer). If the note saves but the audio fails, keep the original file. Press **Retry keeping audio** within two hours to add playback without creating a duplicate note.",
      },
      {
        heading: "Download a meeting's audio",
        body: '1. When a meeting kept its audio, the note\'s header says Audio kept, with a link for each side of the call (Me and Them). Click one to download it as a WAV file.\n2. Kept audio is deleted 90 days after it was recorded or uploaded (the server can keep it longer, or forever). After that the header says "Audio was removed after 90 days"; the transcript and the notes stay.\n3. When your server first starts deleting old audio, it waits 14 days. Recordings due to go say "Audio will be removed on" a date, and their links still work: download what you want to keep before then.',
      },
      {
        heading: 'Name speakers in a transcript',
        body: '1. Open the meeting note and open the **Transcript** panel.\n2. Under Who’s who?, press **Listen** beside any speaker (when the meeting kept audio) to hear a short voice sample, then confirm a guess or click a speaker label to type or pick their name.\n3. After renaming speakers on an enhanced note, press **Update summary** to refresh the notes with the new names.',
      },
      {
        heading: 'Import from Granola',
        body: 'Open [Import from Granola](/meetings/import) and follow the steps there.',
      },
    ],
  },
  {
    slug: 'tasks',
    title: 'Tasks',
    about: 'Add, plan, assign and delete to-dos in Tasks.',
    help: 'https://hotsauce.work/help/tasks.html',
    intro: 'Tasks is your to-do list, with due dates, projects and the team’s shared tasks.',
    sections: [
      {
        heading: 'Find Tasks',
        body: '1. Click Tasks in the left bar, or press {key:go.tasks}. It opens the [Inbox](/tasks).\n2. The sidebar has New task, [Today](/tasks/today), [Upcoming](/tasks/upcoming), [All tasks](/tasks/all), [Done](/tasks/done), Projects and [Import from Todoist](/tasks/import).',
      },
      {
        heading: 'Add a task',
        body: "1. Press {key:tasks.quickAdd} (or New task) and type it. Words like “tomorrow 3pm”, “p1” or “#project” set the date, priority and project.\n2. Press Enter.\n3. To say tasks out loud instead, choose **Ramble** (the mic beside Add task, or in the New task form). Talk, choose **Stop**, untick any you don’t want and add the rest. Name a section, such as “put that under House”, to file a task there; only sections the list already has are used (Inbox and projects have sections; Today, Upcoming and All don't). Ramble inside a project adds tasks to that project unless you name another.",
      },
      {
        heading: 'Link a task to a page or person',
        body: "1. In quick add, or in an open task's title or notes, type `[[` and start typing a name.\n2. Pick a person, meeting, doc, task, note, board, table, file, saved link or clip.\n3. Click away from the box. The name is now a link; click it to open it. To change it, click the text beside it.",
      },
      {
        heading: 'Use sections in List or Board',
        body: '1. Open [Inbox](/tasks) or a project. Choose **Add section**, type a name and press Enter.\n2. Choose **Board** to see a column for each section. **No section** comes first. The board uses the full width of the page, so a wide screen shows more columns; scroll sideways for the rest, or swipe on a phone. Choose **List** to stack the same groups vertically. Each list remembers your view across devices.\n3. Choose **+ Add task** in a column, or type `Send the deck fri /In_review` to add it to In review. Use the Section picker for names with punctuation.\n4. Drag a card to a new position or column. With a keyboard, open a task, tab to **Section**, enter the name and press Enter. Clear that field to move it to No section.\n5. Use the section’s **•••** menu to rename, move or delete it. Deleting a section keeps its tasks in No section. Drag a column heading to change the column order.\n\nEveryone in a Team project shares its sections. Your layout choice stays private. Tasks assigned to you in Team without a project appear in Team Inbox. Todoist imports keep task sections separate from labels.\nSection changes appear in other open sessions without reloading. If someone changes the list\nwhile you rename or remove a section, the edit stops and refreshes the list so you can try again.',
      },
      {
        heading: 'Use subtasks',
        body: '1. Open a task, type a name in **Add a subtask**, and press **Add**. Each subtask is a separate task, with its own notes, due date and assignee. There is one level of subtasks.\n2. In List or Board, the done/total button expands the children. Your browser remembers expanded families. Tick a child inline, or click its title to open it. In the parent’s detail, drag children by their grips to reorder them.\n3. In Inbox or a project List, select a row with {key:tasks.next} or {key:tasks.previous}, then press {key:tasks.indent} to make it a child of the preceding top-level task. {key:tasks.outdent} makes the selected child a separate task. Tab keeps moving focus normally when a control has focus.\n4. **Parent task** in task detail also attaches or detaches a child. Children follow their parent’s project and section. Make them separate tasks before changing between Personal and Team.\n5. Completing a parent completes its open children. **Undo** restores only the fields that completion changed, keeping later edits and children that were already done. Completing a repeating parent moves it to the next date and reopens its children.\n6. Today and Upcoming show a dated child on its own date. Undated children stay below a visible parent. Deleting a parent sends its children to the trash too.',
      },
      {
        heading: 'Import subtasks from Todoist',
        body: 'API imports resolve parent IDs even when children arrive first. Deeper Todoist families become one level under their top task. CSV indentation becomes parent relationships. Importing again updates matching tasks and adds new ones; tasks missing from that import remain here. CSV rows without an ID use a deterministic reference based on project, section, parent title and content, so renaming such a row is a new task.',
      },
      {
        heading: 'Set a due date',
        body: '- Select a task in the list, then press {key:tasks.dueToday} for today or {key:tasks.dueTomorrow} for tomorrow.\n- Or open the task ({key:tasks.open}) and set Due. Repeat makes it come back.\n- {key:tasks.priority} sets priority 1 to 4.',
      },
      {
        heading: 'Complete a task',
        body: 'Tick its circle, or select it and press {key:tasks.complete}. Undo appears for a moment. Done tasks are in [Done](/tasks/done); tick again to reopen one.',
      },
      {
        heading: 'Rename a task',
        body: 'Select it and press {key:tasks.edit}, or open it and change the Title.',
      },
      {
        heading: 'Move a task to another project or to Team',
        body: '1. Open the task.\n2. Change Project to move it to another project.\n3. Change Space to move it between Personal and Team. Only a team task can be assigned to someone else.',
      },
      {
        heading: 'Share a task with the team',
        body: 'Move it to Team (above), then set Assignee. Team tasks have comments at the bottom where you can @mention someone.',
      },
      {
        heading: 'Delete a task',
        body: '1. Open the task → **More** (top right of the task) → **Delete task** → Delete. Or select it in the list and press {key:tasks.delete}, then Delete.\n2. It goes to the space’s trash, and its history stays.',
      },
      {
        heading: 'Restore a deleted task',
        body: 'There is no Undo or Trash screen for a deleted task. Ask Ask (press {key:global.assistant}) “bring back the task I deleted called …” and it puts it back where it was. (Undo on the message at the bottom of the screen takes back ticking a task off.) Tasks put away by a tidy-up come back from **More** → **Recently tidied**.',
      },
      {
        heading: 'Tidy up old tasks',
        body: '1. When you have five or more tasks you made over 30 days ago with no date, a line at the top of Inbox says so. Click **Review**, or open **More** (⋯, top right) → **Tidy up…** at any time.\n2. Every task in the list is ticked. Untick any you want to keep, then click **Move to Trash**.\n3. **Undo** on the message at the bottom brings them back. Later, **More** → **Recently tidied** → **Bring back** does it for 30 days.\n4. **Not now** hides the line for 30 days. Tasks with a date, repeating tasks, tasks given to someone else, tasks with comments and tasks with subtasks are never suggested.',
      },
      {
        heading: 'Move around the list',
        body: '{key:tasks.next} next task, {key:tasks.previous} previous task, {key:tasks.open} open it.',
      },
      {
        heading: 'Attach a file',
        body: 'Open the task → **Attach a file**.',
      },
    ],
  },
  {
    slug: 'notes',
    title: 'Notes',
    about: 'Sticky notes and checklists in Notes, with Archive and Trash.',
    help: 'https://hotsauce.work/help/notes.html',
    intro: 'Notes are quick sticky notes and checklists.',
    sections: [
      {
        heading: 'Find Notes',
        body: '1. Click Notes in the left bar, or press {key:go.notes}. It opens [Notes](/notes).\n2. The sidebar has New note, Notes, Labels, [Archive](/notes/archive), [Trash](/notes/trash) and [Import from Google Keep](/notes/import).',
      },
      {
        heading: 'Make a note',
        body: 'Press New note (or {key:global.create}), type, and click away. It saves as you go.',
      },
      {
        heading: 'Link a note to a page or person',
        body: 'In a note or a checklist line, type `[[` and start typing a name, then pick it. When you click away it becomes a link you can open.',
      },
      {
        heading: 'Rename a note',
        body: 'Open it and change its title at the top.',
      },
      {
        heading: 'Pin, colour and label a note',
        body: '- Select a note and press {key:notes.pin} to pin it to the top.\n- Open it and use Background color or Labels in the row of tools.',
      },
      {
        heading: 'Archive a note',
        body: 'Select it and press {key:notes.archive}, or use Archive in its tools. Archived notes are in [Archive](/notes/archive); press {key:notes.archive} there to bring one back.',
      },
      {
        heading: 'Move a note to Team',
        body: 'Open the note → the share icon in its tools → **Move to Team**. Team notes are shared with everyone.',
      },
      {
        heading: 'Share a note',
        body: 'Open the note → the share icon in its tools → **Share read-only link**. The same menu has **Copy read-only link** and **Turn off read-only link**.',
      },
      {
        heading: 'Delete a note',
        body: '1. Open the note → **More** → **Delete note**. Or hover its card and press Delete.\n2. It goes to [Trash](/notes/trash).',
      },
      {
        heading: 'Restore a deleted note',
        body: '1. Open [Trash](/notes/trash) in the Notes sidebar.\n2. Hover the note → Restore. It goes back where it was (your notes, or the archive).\n3. Notes in Trash are deleted for good after 30 days. Delete forever removes one now; it stays in the history.',
      },
      {
        heading: 'Attach a file',
        body: 'Open the note → **Attach a file**.',
      },
    ],
  },
  {
    slug: 'files',
    title: 'Files',
    about: 'Upload, organize, share and delete files (PDFs, decks, pictures) in Files.',
    help: 'https://hotsauce.work/help/files.html',
    intro:
      'Files keeps uploaded files such as PDFs, decks, spreadsheets and pictures, with their text searchable. Search covers only the first sheet of `.ods`, `.xls`, `.xlsb` and `.xlsm` workbooks. It can find text across sheets in `.xlsx` files.',
    sections: [
      {
        heading: 'Find Files',
        body: '1. Click Files in the left bar, or press {key:go.files}. It opens [Files](/files).\n2. The sidebar has Upload files, Team files, Personal files and [Recent](/files/recent).',
      },
      {
        heading: 'Upload or import a file',
        body: '1. Open Team files or Personal files, and the folder you want.\n2. Press Upload (or {key:files.upload}) and pick the files. You can also drop files on the page.\n3. To bring files from Google Drive, press **Google Drive** (on a phone, **More** → **Import from Google Drive**), browse My Drive, Recent, Shared with me or Shared drives, select one or more files, and press **Import**. Native Google Docs, Sheets and Slides import as Office files by default (tick the PDF box if you want PDF copies instead).',
      },
      {
        heading: 'Rename a file',
        body: 'Hover the file → ⋯ (More for …) → **Rename** → type the name → Rename. Or open the file → **More** → **Rename**.',
      },
      {
        heading: 'Move a file to a folder or to Team',
        body: '1. Hover the file → ⋯ → **Move to folder** → type the folder path (like Contracts/2026) → Move.\n2. The same menu has Move to Team files (or Move to Personal files).',
      },
      {
        heading: 'Share a file',
        body: '1. Hover the file → ⋯ → **Copy link**, for people in your organization.\n2. For a link that can reach people outside, open the file → Share → **Share read-only link**.\n3. **Download** saves it to your computer.',
      },
      {
        heading: 'Delete a file',
        body: '1. Hover the file → ⋯ → **Delete** (or open it → **More** → **Delete file**).\n2. Press Delete. It moves to the trash and stays in the history.',
      },
      {
        heading: 'Restore a deleted file',
        body: 'There is no Trash screen for files yet. Ask Ask (press {key:global.assistant}) “bring back the file I deleted called …”. Copies put away by a tidy-up come back from **More** → **Recently tidied**.',
      },
      {
        heading: 'Tidy up duplicate files',
        body: '1. **More** (⋯, top right) → **Tidy up…** lists the extra copies of files you uploaded more than once (the same file, byte for byte, in the same space). The oldest copy always stays.\n2. Untick any you want to keep, then click **Move to Trash**. With five or more, a line at the top of Files offers **Review** too.\n3. **Undo** on the message brings them back; **More** → **Recently tidied** → **Bring back** does it for 30 days.',
      },
      {
        heading: 'Folders',
        body: '- **New folder** at the top makes one.\n- A folder’s ⋯ (Folder actions) has **Rename** and **Delete folder**. Deleting a folder moves it and every file in it to the trash.',
      },
      {
        heading: 'PDFs: sign and edit',
        body: '- **Send for signature** on a PDF’s ⋯ starts a signing request (see Sign).\n- **Share with tracking** on a PDF’s ⋯ (or open PDF) creates a tracked deck with per-recipient links and slide analytics (see Send).\n- While online, open **PDF tools** to combine PDFs with bookmarks, split, rotate, shrink or redact pages. **Make searchable** → **Review text first** lets you correct uncertain lines in scans.\n- Under **Security & info**, edit document details, use **Strip all metadata** to remove document properties and embedded XMP, or set an AES-256 password.\n- Passwords stay on this device. Each save uploads a new copy to the original folder. Copies keep the opening password by default. If files have different passwords or restrictions without an opening password, choose protection before saving.\n- Anyone with access to that folder can read a copy made with **Save unlocked copy** or **Save without a password**. In Team files, that includes the whole team.',
      },
      {
        heading: 'Audio and video recordings',
        body: '- **Transcribe as meeting note** on a recording’s ⋯ menu (or in the open file, for M4A, MP3, WAV, OGG, WebM, MP4 and MOV files) extracts the audio, creates a new speaker-separated meeting note and opens it to enhance. The original file stays untouched in Files.',
      },
      {
        heading: 'Shared screenshots',
        body: 'Screenshots shared from the Mac app land in Personal files → Screenshots and are deleted after 30 days. Open one and press Keep to keep it.',
      },
    ],
  },
  {
    slug: 'boards',
    title: 'Boards',
    about: 'Whiteboards in Boards.',
    help: 'https://hotsauce.work/help/whiteboard.html',
    intro: 'Boards are whiteboards for sketching and sticky notes, alone or together.',
    sections: [
      {
        heading: 'Find Boards',
        body: 'Click Boards in the left bar, or press {key:go.boards}. It opens [Boards](/boards), with Personal boards and Team boards.',
      },
      {
        heading: 'Make a board',
        body: 'Press New board under Personal boards, or New team board under Team boards.',
      },
      {
        heading: 'Rename a board',
        body: 'Open it and click its title (Board title) at the top. Type the new name.',
      },
      {
        heading: 'Share a board',
        body: '1. Make it under Team boards so the team can open it.\n2. Open the board → Share at the top (on a phone, **More**) → **Copy link**, or **Copy to paste into a doc** to show it inside a doc.',
      },
      {
        heading: 'Delete a board',
        body: '1. Open the board → **More** → **Delete board**.\n2. Press Delete board again to confirm.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t move a board between Personal and Team from the screen: make a new board in the other place, or ask Ask to move it. To restore a deleted board, ask Ask (press {key:global.assistant}) “bring back the board I deleted”.',
      },
    ],
  },
  {
    slug: 'tables',
    title: 'Tables',
    about: 'Spreadsheets with formulas in Tables.',
    help: 'https://hotsauce.work/help/tables.html',
    intro: 'Tables are spreadsheets with formulas, in the team space or your own.',
    sections: [
      {
        heading: 'Find Tables',
        body: 'Click Tables in the left bar, or press {key:go.tables}. It opens [Tables](/tables).',
      },
      {
        heading: 'Make a table',
        body: '1. Press New table, **Import** to bring in a CSV, TSV, Excel (`.xlsx`, `.xlsm`, `.xls`, `.xlsb`) or OpenDocument (`.ods`) file, or **Google Drive** to import a Google Sheet or spreadsheet from Google Drive.\n2. For a protected workbook, enter the password in your browser. The new table follows the space’s access rules.\n3. Tables imports one sheet. Put the sheet you need first and check formulas against the original. References to other sheets won’t work.',
      },
      {
        heading: 'Rename a table',
        body: 'Open it and change the Table name at the top.',
      },
      {
        heading: 'Edit cells',
        body: '- {key:tables.move} moves between cells and {key:tables.nextCell} goes to the next one.\n- {key:tables.edit} edits the cell; {key:tables.clear} clears the selected cells; {key:tables.selectAll} selects every cell.\n- {key:tables.undo} undo, {key:tables.redo} redo, {key:tables.save} save.',
      },
      {
        heading: 'Share or download a table',
        body: '1. Team tables are open to everyone in the team; send the page’s address.\n2. Open the table → **More** → **Download CSV** or **Download Excel**.',
      },
      {
        heading: 'Delete a table',
        body: '1. Open the table → **More** → **Delete table**.\n2. Press Delete. It moves to the space’s trash, and its history stays.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t move a table between Personal and Team from the screen, and there is no Trash screen to restore one: ask Ask (press {key:global.assistant}) to move it or bring it back. A form’s answers table has **Open the form** at the top.',
      },
    ],
  },
  {
    slug: 'forms',
    title: 'Forms',
    about: 'Make forms, collect answers and delete forms in Forms.',
    help: 'https://hotsauce.work/help/forms.html',
    intro: 'Forms collect answers from teammates or people outside, into a table.',
    sections: [
      {
        heading: 'Find Forms',
        body: 'Click Forms in the left bar, or press {key:go.forms}. It opens [Forms](/forms).',
      },
      {
        heading: 'Make a form',
        body: '1. Press New form.\n2. Type the Form title and add questions. Press {key:forms.save} to save.',
      },
      {
        heading: 'Rename a form',
        body: 'Open it and change its Form title.',
      },
      {
        heading: 'Share a form',
        body: '1. Open the form → Share (on a phone, **More**) → **Copy link**, and send the link.\n2. Open (on a phone, **More** → **Open the form**) shows it as people will see it.\n3. Settings (Form settings) chooses who can answer.',
      },
      {
        heading: 'See and download the answers',
        body: '1. Open the form → its answers.\n2. **Download CSV**, or open them as a table. Delete answer removes one.',
      },
      {
        heading: 'Delete a form',
        body: '1. Open the form → **More** → **Delete form**.\n2. Press Delete. The form and its answers move to the space’s trash, and the link stops working.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t move a form between Personal and Team from the screen, and there is no Trash screen to restore a deleted form: ask Ask (press {key:global.assistant}) to move it or bring it back.',
      },
    ],
  },
  {
    slug: 'sign',
    title: 'Sign',
    about: 'Send PDFs for signature and sign them in Sign.',
    help: 'https://hotsauce.work/help/sign.html',
    intro: 'Sign sends a PDF for signature and keeps the signed copy with an audit trail.',
    sections: [
      {
        heading: 'Find Sign',
        body: 'Click Sign in the left bar, or press {key:go.sign}. It opens [Sign](/sign).',
      },
      {
        heading: 'Send a PDF for signature',
        body: '1. Open [Sign](/sign) and press **New envelope** → choose **Upload PDF**, **Google Drive** (PDFs, Google Docs and Slides export automatically as PDF), or **Pick from Files**. You can also start from Files by hovering a PDF → ⋯ → **Send for signature**.\n2. Add who signs and who gets a copy, and place the fields.\n3. Press Send. Each signer gets an email with a link.',
      },
      {
        heading: 'Sign something sent to you',
        body: 'Open it from Needs you on Today, or from the link in your email, and follow the steps.',
      },
      {
        heading: 'Share the signed copy',
        body: 'When everyone has signed, the signed PDF is saved next to the original in Files. Share it from there.',
      },
      {
        heading: 'Delete a request',
        body: 'Open it in Sign → **Delete envelope** → Delete. It moves to the trash; the PDF it was made from stays in Files.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t rename or move a signing request; it keeps the PDF’s name. To restore a deleted one, ask Ask (press {key:global.assistant}). Copy to a new draft starts a fresh request from an old one.',
      },
    ],
  },
  {
    slug: 'send',
    title: 'Send',
    about:
      'Share PDF decks with tracked per-recipient links, access controls, and slide-by-slide viewing analytics in Send.',
    help: 'https://hotsauce.work/help/files.html',
    intro:
      'Send shares PDF decks outside your organization with per-recipient links, email or passcode gates, and page-by-page viewing time stats.',
    sections: [
      {
        heading: 'Find Send',
        body: 'Click Send in the left bar (or All apps → Organize → Send), or press {key:go.send}. It opens [Send](/send).',
      },
      {
        heading: 'Send a deck',
        body: '1. Open [Send](/send) and press **New deck** (or press {key:global.create}).\n2. Choose **Upload PDF** to upload a PDF up to 50 MB, **Google Drive** to import a PDF, Google Slides, or Google Doc as a PDF, or **Pick from Files** to use an existing PDF.\n3. Or from Files, hover a PDF → ⋯ → **Share with tracking** (or open the PDF → **Share with tracking**).',
      },
      {
        heading: 'Share links and access controls',
        body: '1. Open a deck in Send and press **New link** to create a named link (for example, one per investor or customer).\n2. Choose whether to **Require email to view**, set an optional **Passcode**, pick when the link **Expires**, and toggle **Allow PDF download** (off by default). Changing another setting leaves the original expiry in place.\n3. Press **Copy link** to copy the `/d/…` address, **Edit** to change its rules, or **Turn off** to stop it immediately.',
      },
      {
        heading: 'View slide analytics',
        body: 'Open any deck to see total views, unique viewers, average time, average completion, a **Time per page** bar chart, and the **Visits** list. Click any visit row to see that reader’s exact time on each page.',
      },
      {
        heading: 'Rename, move, or delete a deck',
        body: '1. Open the deck → ⋯ (Deck actions) → **Rename deck** to change its title.\n2. Open ⋯ → **Move to Team** (or **Move to Personal**) to share management and analytics with teammates; visit history moves with the deck.\n3. Open ⋯ → **Delete deck** to move the deck to the trash and stop all of its links immediately. The original PDF stays in Files.',
      },
      {
        heading: 'Restore a deleted deck',
        body: 'There is no Trash screen for Send yet. Ask Ask (press {key:global.assistant}) to restore the deleted file from `.trash/`.',
      },
      {
        heading: "What you can't do here",
        body: 'Live version swaps, Docs/Slides snapshots, dynamic watermarks, verified email codes, NDA gates, and Data Rooms are planned for later slices of Send.',
      },
    ],
  },
  {
    slug: 'checkins',
    title: 'Check-ins',
    about: 'Recurring team questions in Check-ins: make, answer, pause and delete.',
    help: 'https://hotsauce.work/help/checkins.html',
    intro:
      'Check-ins ask the team a question on a schedule, like “What did you work on this week?”, and collect the answers in one place.',
    sections: [
      {
        heading: 'Find Check-ins',
        body: 'Click Check-ins in the left bar, or press {key:go.checkins}. It opens [Check-ins](/checkins). Questions waiting for you also show in Needs you on Today.',
      },
      {
        heading: 'Answer a check-in',
        body: 'Open it, type your answer and press Post answer (or {key:checkins.post}). The Dictate button lets you say it instead: the box glows orange and your words appear live in grey at the cursor while it listens, press Dictate again (or Space) to add the cleaned words.\n\nTo write it from a few points, jot them in the box and press **Write it out**: they become a full answer in your own voice, with **Undo** to get your points back. Nothing is posted until you press Post answer.',
      },
      {
        heading: 'Make a check-in',
        body: 'Admins press New check-in, write the question, pick who is asked and how often, and save.',
      },
      {
        heading: 'Rename or change a check-in',
        body: 'Admins: open it → Settings (on a phone, **More** → Settings) → change the question, the people or the schedule. Paused stops it asking for now.',
      },
      {
        heading: 'Share the answers',
        body: 'Everyone asked can read every answer on the check-in’s page. In Settings, Summary goes to sends one summary once everyone has answered.',
      },
      {
        heading: 'Delete a check-in',
        body: 'Admins: open it → **More** → **Delete check-in**. It moves to the trash with its answers, and stays in the history.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t move a check-in between spaces; every check-in belongs to the team. To restore a deleted one, ask Ask (press {key:global.assistant}).',
      },
    ],
  },
  {
    slug: 'links',
    title: 'Links',
    about: 'Save web pages and PDFs to read later in Links, with highlights.',
    help: 'https://hotsauce.work/help/links.html',
    intro: 'Links keeps web pages and PDFs to read later, with your highlights and notes.',
    sections: [
      {
        heading: 'Find Links',
        body: 'Click Links in the left bar, or press {key:go.links}. It opens [Links](/links).',
      },
      {
        heading: 'Save a link',
        body: '1. Paste the address into Save a link at the top of [Links](/links), or open [Save a link](/links/save). You can also press **Add a PDF** or **Google Drive** to add PDFs or Google Docs to your reading list.\n2. From Chrome, click the Hotsauce extension’s icon on the page. On a phone, use the Save link shortcut.',
      },
      {
        heading: 'Read and highlight',
        body: '- Open the link. Select words to highlight them or add a note.\n- {key:links.done} marks it done (or back to Unread). {key:links.original} opens the original page.\n- For a PDF, **Open PDF**; if the page links one, **Add the PDF** keeps it too.',
      },
      {
        heading: 'Read the Daily Edition',
        body: "1. Open [Links](/links?view=edition) and click the **Edition** tab, next to Unread. The Mac app has Go → Daily Edition.\n2. Each morning it lists the pages you saved but haven't read, a few lines each, grouped by topic. Click **Read** to open one; the check marks it done.\n3. **Archive the rest** marks done every page you haven't opened; **Undo** brings them back.\n4. **Arrives at** picks the hour it's made (7 AM unless you change it). **Notify me** sends one notification then, only when there's something to read. **Make it again** adds what you saved since it was made.\n5. If you don't open the Edition for 14 days, it stops being made each morning. Open it and today's is made on the spot; the mornings start again.",
      },
      {
        heading: 'Tidy up old saves',
        body: '1. When you have five or more pages you saved over two months ago and never opened, a line at the top of Unread says so. Click **Review**, or open **More** (⋯, top right) → **Tidy up…** at any time.\n2. Every page in the list is ticked. Untick any you want to keep, then click **Archive**. They move to the Archive tab.\n3. **Undo** on the message at the bottom brings them back. Later, **More** → **Recently tidied** → **Bring back** does it for 30 days.\n4. **Not now** hides the line for 30 days.',
      },
      {
        heading: 'Share a link with the team',
        body: 'Open the link → Share (on a phone, **More**) → Share with team. Your highlights go with it. **Copy link** copies the Hotsauce link; **Copy the page’s web address** copies the original.',
      },
      {
        heading: 'Move a link back to Personal',
        body: 'Open a team link you saved → Share → **Make private**.',
      },
      {
        heading: 'Delete a link',
        body: 'Open the link → **More** → **Delete link**.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t rename a saved link; it keeps the page’s title. To restore a deleted one, ask Ask (press {key:global.assistant}).',
      },
    ],
  },
  {
    slug: 'clips',
    title: 'Clips',
    about: 'Record, trim, share and delete screen recordings in Clips.',
    help: 'https://hotsauce.work/help/clips.html',
    intro: 'Clips are screen recordings with a transcript and summary, shared as a link.',
    sections: [
      {
        heading: 'Find Clips',
        body: 'Click Clips in the left bar, or press {key:go.clips}. It opens [Clips](/clips).',
      },
      {
        heading: 'Record a clip',
        body: '1. Press Record a clip, or open [Record a clip](/clips/new).\n2. Pick the screen or window, and the camera and mic if you want them. Start, then Stop when you’re done.',
      },
      {
        heading: 'Watch a clip',
        body: '{key:clips.play} play or pause, {key:clips.back5} and {key:clips.forward5} jump 5 seconds, {key:clips.back10} and {key:clips.forward10} jump 10 seconds, {key:clips.slower} and {key:clips.faster} change the speed, {key:clips.fullscreen} full screen, {key:clips.mute} mute.',
      },
      {
        heading: 'Rename or trim a clip',
        body: '- Rename: open the clip and press the pencil (Rename) beside its title.\n- Trim: press Trim at the top (on a phone, **More** → **Trim**) to cut the start and end. Trim keeps the original so you can restore it.',
      },
      {
        heading: 'Share a clip',
        body: 'Open the clip → Share (on a phone, **More**) → **Copy link**, or **Share read-only link** for people outside. **Download** saves the video.',
      },
      {
        heading: 'Delete a clip',
        body: 'Open the clip → **More** → **Delete clip** → Delete. This can’t be undone: the clip is deleted for everyone with the link.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t move a clip between spaces, and you can’t restore a deleted clip.',
      },
    ],
  },
  {
    slug: 'dictate',
    title: 'Dictate',
    about: 'Dictate on a Mac and voice notes on a phone.',
    help: 'https://hotsauce.work/help/dictate.html',
    intro:
      'Dictate turns speech into clean text: hold a key on a Mac and talk into any app, or record a voice note on your phone.',
    sections: [
      {
        heading: 'Find Dictate',
        body: '1. Click Dictate in the left bar, or press {key:go.dictate}. It opens [Dictate](/dictate).\n2. On a computer it shows [the Mac page](/dictate/mac): your word counts, recent dictations, Shortcut and sounds, Models, Words, Snippets and Connected Macs.\n3. On a phone it shows [Voice notes](/dictate/voice).',
      },
      {
        heading: 'Dictate on a Mac',
        body: '1. Install the Mac app (**Get the Mac app** in the account menu, or Settings → Hotsauce Apps).\n2. Click into any app, hold the right Option key and talk. Let go and the text appears.\n3. Change the key under Shortcut and sounds, or Hotkey in the Mac app’s menu bar menu. You can also set an optional **Write it out key** in Settings → Dictate to hold or double-tap for a single Write it out dictation without changing your default mode.\n4. Settings → Dictate → **Mode** sets your default; switching modes from the Mac menu bar or clicking the mode badge on the floating bar applies to the next dictation only and snaps back afterward.\n5. In hands-free dictation (double-tap your key), click the pause button on the floating bar (or open `hotsauce://dictate/pause`) to pause and release your microphone, then click Resume to keep talking—or press your dictation key to finish what you already said.\n6. Highlight text in any app and dictate in Clean up or Write it out (with AI cleanup on) to edit that text by voice (“make this shorter”, “turn this into bullets”) or draft a reply to a highlighted message. The floating bar shows a “With selected text” badge; editable text is replaced in place, and replies to read-only text are copied to your clipboard ready to paste. (Off in Literal mode and never reads password fields.) A failed edit leaves the original selection intact. For long selections, edit a shorter passage at a time.\n7. With newer AirPods (Pro 2 and later, AirPods 4) as the Mac’s mic, the Mac app keeps them ready in stereo call mode so dictation starts at once; they go back to music mode after 10 quiet minutes. With older AirPods or another Bluetooth headset, Dictate records with the Mac’s own mic instead. To dictate through such a headset anyway, pick it in Settings → [Dictate](/settings/dictate) → Microphone priority.',
      },
      {
        heading: 'Dictate on an iPhone',
        body: 'Settings → [Hotsauce Apps](/settings/apps) → iPhone dictation connects an iPhone and shows how to make the shortcut (see the Phone guide). The Hotsauce iPhone app adds a keyboard, Hotsauce Dictate, whose mic key types what you say at the cursor (also in the Phone guide).',
      },
      {
        heading: 'Record a voice note',
        body: '1. On your phone, open [Voice notes](/dictate/voice) and tap record (or press {key:recording.toggle} on a computer). {key:recording.pause} pauses and resumes.\n2. Tap stop. You get a title, a summary and any to-dos.',
      },
      {
        heading: 'Rename a voice note',
        body: 'Open it and change its title at the top, like a meeting note.',
      },
      {
        heading: 'Share a voice note',
        body: 'Open it → Share, or Copy text. Send to-dos to Tasks turns its to-dos into tasks.',
      },
      {
        heading: 'Move a voice note into a folder',
        body: 'Voice notes are meeting notes: open one → the folder button → **Move to folder**.',
      },
      {
        heading: 'Attach a voice note to a meeting',
        body: 'Open a voice note → **Attach to a meeting** → pick the calendar meeting. It gets the meeting’s title, attendees, and meeting template, re-enhances with the meeting’s context, and counts as that meeting’s notes everywhere in Meetings and People.',
      },
      {
        heading: 'Delete a voice note',
        body: 'Open it → Delete → OK. It removes the note, its transcript and any kept audio. Ask (press {key:global.assistant}) can bring the note back from history.',
      },
      {
        heading: 'Add words it should spell your way',
        body: 'Open Dictate → Words, add names and terms to your list or the team’s, approve one-tap suggestions discovered from your meetings and calendar, and add the ways each gets misheard.',
      },
      {
        heading: 'Quick dictate in the browser',
        body: '1. Open [Dictate](/dictate) and pick **Clean**, **Fast**, or **Write it out**.\n2. Press **Tap to dictate**, wait until you see Listening, speak, and press **Stop & finish**. The cleaned text copies automatically and syncs to your recent dictations list; on phones, press **Share** to send it to any app.\n3. Set an optional **How I write** note in Settings → Dictate to guide Write it out’s tone.',
      },
      {
        heading: 'Expand spoken phrases with Snippets',
        body: 'Open Dictate → **Snippets** and add a spoken phrase (such as “my booking link”) and the full single- or multi-line text to paste into **My snippets** or **Team snippets**. Saying the phrase expands it everywhere you dictate, including offline on a Mac; your own snippets win on a clash.',
      },
      {
        heading: 'Try a recent Mac dictation again',
        body: 'Under Dictate → On this Mac → **Recent dictations**, click **Try again** on any entry to re-run it as **Clean up (Careful)**, **Write it out** (shaped for the app it came from), or **As spoken** without re-dictating. The entry updates in place so **Copy** and **Paste** use the new version right away, and **Switch back** returns to what was originally saved. Retry is available only for the same account and workspace. If the rewrite fails, the previous text stays in place.',
      },
      {
        heading: "What you can't do here",
        body: 'Your Mac dictations stay on your Mac: you can’t rename, move or restore them, and Dictation history in the Mac app’s Settings clears them.',
      },
    ],
  },
  {
    slug: 'people',
    title: 'People',
    about: 'People, the directory of everyone you meet with.',
    help: 'https://hotsauce.work/help/people.html',
    intro: 'People combines team contacts with people from your meetings, tasks and calendar.',
    sections: [
      {
        heading: 'Find People',
        body: 'Click People in the left bar, or press {key:go.people}. It opens [People](/people).',
      },
      {
        heading: 'Look someone up',
        body: 'Search by name, email, company, tag, owner, location or job title, and open their page: past and next meetings, open tasks and a shared note.',
      },
      {
        heading: 'Add a note about someone',
        body: 'Open their page and write in the shared note. The whole team sees it.',
      },
      {
        heading: 'Add a contact or update a profile',
        body: '1. Choose **Add contact**, enter an email and any details you know, then choose **Add to team**. Everyone on the team can see this contact.\n2. To import saved contacts from Google, choose **Google Contacts** at the top of People, filter by label or search, select who to bring in, and choose **Import**. Existing contacts only have blank fields filled in (saved details are never overwritten).\n3. On a shared contact, choose **Add profile details** or **Edit profile**. Add a role, company, location, phone number, LinkedIn profile, relationship owner, introduction or tags, then choose **Save profile**. The owner is a label. It doesn’t assign tasks.\n4. People from private meetings stay private unless you add them as team contacts yourself. Company pages group contacts by work email domain.',
      },
      {
        heading: 'Follow up',
        body: '1. Open a person and choose **+ Follow-up**. You can also expand the open items from recent meetings and choose **Use as follow-up**. These are suggestions from the meeting, whoever owns them.\n2. Review the private task and date, then choose **Save follow-up**. It appears in Tasks and in Today when due. Completing it leaves the original meeting checklist alone.\n3. Open **Needs attention** in People for due and overdue follow-ups. Show all open follow-ups to include future dates. Choose **Tomorrow** to move a due date or **Done** to complete the task.',
      },
      {
        heading: "What you can't do here",
        body: 'You can rename a shared contact in their profile. You can’t change their email, move, delete or restore a contact here. Share a profile by sending its address. Each member sees only the meetings and tasks they can read.',
      },
      {
        heading: 'Search your network',
        body: '1. Choose **Network** in People. Type names, roles, tags or topics from the five latest meeting titles. Select **Has an introduction path** for recorded introductions and teammates who attended a meeting with that person. Open the linked meeting to check.\n2. For a question like “Which outside founders have we met more than twice?”, choose **Ask AI**. Only the question goes to the workspace model. Check the filters it chose. If AI is unavailable, use keywords.\n3. Activity counts meetings from the past 90 days. A recent sent email adds one point, however many you sent. Frequent means at least three points. Choose Quiet for 30 or 90 days since the last recorded activity. Missing dates are separate.\n4. Add a line starting with Role, Company or Location followed by a colon in About, or include a single LinkedIn profile URL. People fills gaps from these notes without changing saved profile fields.',
      },
      {
        heading: 'Sync recent Gmail contacts',
        body: '1. In Network, expand Gmail and choose **Sync Gmail**. If asked, allow Google metadata access, then return and sync again. Your admin must have enabled Gmail API access for the Google sign-in app.\n2. This checks up to 50 sent messages for dates and single To recipients. It skips mail with several recipients, Cc or Bcc, and never reads subjects or bodies. If Gmail is busy, wait a few minutes and sync again. Results last until you leave Network or choose **Clear results**. Sync again for fresh activity.\n3. For a new recipient choose **Review team contact**. Check the fields before choosing **Add to team**. Other members can then see those fields. Your mail activity stays private.',
      },
      {
        heading: 'Keep in touch',
        body: 'On a person’s page choose **Keep in touch** and pick weekly, monthly, quarterly or yearly. The reminder starts from your last dated meeting note or today if there isn’t one. A later meeting note resets it. Choose **We spoke today** for a call or email, **Snooze 1 week** to put off a due reminder or **Off** to stop. Only you see these settings.',
      },
      {
        heading: 'Save a Network search',
        body: 'Choose **Save search** after filtering Network or using Ask AI. Name it, choose how often to review it and select **Save privately**. Pick On demand to keep it as a shortcut. **Manage saved searches** lets you change the schedule or remove a search.\n\nOpen **Needs attention** or the People tile on Today for due reminders and current match counts. Reviews reuse the saved filters on directory contacts, excluding temporary Gmail results. Open a search to see the matches. Choose **Mark reviewed** in Needs attention to start the next interval. Reviews appear in the app without sending email or push alerts.',
      },
      {
        heading: 'Automatic enrichment',
        body: "The directory fills missing details from attendee names, labeled About lines such as **Role** and Based in, and company names saved for the same work domain. Conflicting company names are skipped. Saved profile fields always take priority.\n\nFor optional public lookups, an admin must configure Anthropic, set a positive monthly assistant limit and turn on **Allow web research in People** in **Organization → AI**. Each member can then open **Automatic enrichment** in the directory and choose **Enable web research**. It sends the full name and work domain of external contacts from past meetings to Anthropic. It skips guessed names and recognized personal email domains. Checks count toward your assistant allowance. A check that fails waits a day before trying that person again, so revisiting the directory doesn't spend more. If another check is already running, wait a minute and choose **Check next 3**.\n\nEach visit checks up to three eligible profiles. Choose **Check next 3** for another batch. Checks expire after 90 days, including searches without a match. Open a profile to review private suggestions and their sources on the employer’s website. Verify them before adding anything to the shared profile. **Turn off and clear suggestions** stops new lookups and clears current suggestions from personal space. Earlier versions remain in Git history.",
      },
    ],
  },
  {
    slug: 'briefcast',
    title: 'Briefcast',
    about: 'Briefcast, the daily spoken briefing.',
    help: 'https://hotsauce.work/help/briefcast.html',
    intro:
      'Briefcast writes a five-minute briefing about your day each weekday morning and reads it aloud.',
    sections: [
      {
        heading: 'Find Briefcast',
        body: 'Click Briefcast in All apps, or press {key:go.briefcast}. It opens [Briefcast](/briefcast).',
      },
      {
        heading: 'Listen',
        body: 'Press play, change the speed, or read the script. Past briefings are below.',
      },
      {
        heading: 'Send it to your podcast app',
        body: 'Press Listen in your podcast app and add the private feed address to any podcast app. Make a fresh one any time; don’t share it.',
      },
      {
        heading: 'Why briefings stopped coming',
        body: 'If you don’t open Briefcast or play a briefing for 14 days, new briefings pause, so nobody pays for briefings that go unheard. Open [Briefcast](/briefcast), or play an episode in Briefcast or on Today, and they start again the next weekday morning.\n\nIf you subscribed in a podcast app that downloads new episodes, each download counts as listening, so briefings keep coming. To stop them, unsubscribe in the podcast app, or press Turn off under Listen in your podcast app in [Briefcast](/briefcast). Playing an episode your podcast app already downloaded may never reach Hotsauce, so it doesn’t restart briefings; open Briefcast instead.',
      },
      {
        heading: "What you can't do here",
        body: 'Briefings are written for you each morning, so you can’t make, rename, move, delete or restore one.',
      },
    ],
  },
  {
    slug: 'pages',
    title: 'Pages',
    about: 'Web pages published by AI tools, under Pages in Docs.',
    help: 'https://hotsauce.work/help/sharing.html',
    intro:
      'Pages are web pages, like reports and dashboards, that AI tools connected to Hotsauce publish to your workspace. Every version is kept.',
    sections: [
      {
        heading: 'Find Pages',
        body: 'Open Docs and press Pages in the sidebar, or open [Pages](/pages).',
      },
      {
        heading: 'Make a page',
        body: 'Ask an AI tool connected to Hotsauce, or Ask (press {key:global.assistant}), to publish a page. Ask shows a Confirm button first.',
      },
      {
        heading: 'Share a page',
        body: 'Open the page → Share (on a phone, **More**) → **Copy link**, or **Share read-only link** for people outside.',
      },
      {
        heading: 'Older versions',
        body: 'Pick a version at the top of the page to see an earlier one.',
      },
      {
        heading: 'Delete a page',
        body: 'Open the page → **More** → **Delete page**.',
      },
      {
        heading: "What you can't do here",
        body: 'You can’t rename or move a page yourself, or restore a deleted one: ask Ask (press {key:global.assistant}) to republish it with a new title or bring it back.',
      },
    ],
  },
  {
    slug: 'ask',
    title: 'Ask',
    about: 'Ask, the AI assistant: open it, use recipes, undo and confirm its changes.',
    help: 'https://hotsauce.work/help/assistant.html',
    intro: 'Ask is the AI assistant. It knows what is in your workspace and can do things for you.',
    sections: [
      {
        heading: 'Open Ask',
        body: '1. Press {key:global.assistant}, or click the round sparkle button in the bottom-right corner.\n2. Or press {key:global.commandK}, type your question and choose Ask the assistant.\n3. Press {key:global.assistant} again, or {key:global.close}, to close it.',
      },
      {
        heading: 'Ask about the page you are on',
        body: 'With a doc or meeting note open, a chip in the panel shows it, so “summarize this” works. Remove the chip to ask about everything.',
      },
      {
        heading: 'Dictate a question',
        body: 'Press the mic button beside Ask and talk: your words appear live in grey at the cursor while the button turns red, then clean up when you stop (or press Escape to cancel).',
      },
      {
        heading: 'Recipes',
        body: 'Recipes are saved questions. Click one under the box, or type / to pick one. Press the book button beside a question you asked (Save as recipe) to make one.',
      },
      {
        heading: 'Undo what Ask changed',
        body: 'Making or changing a doc, task or note happens at once, with Undo under the answer. Press it to put things back.',
      },
      {
        heading: 'Confirm a delete, move, share or publish',
        body: 'Deleting or moving a file, turning on a read-only link and publishing a page wait for you: press **Confirm** in the panel. If you don’t, nothing happens.',
      },
      {
        heading: 'Past conversations',
        body: 'The clock button at the top of the panel lists them. Only you can see them, and you can delete any of them.',
      },
    ],
  },
  {
    slug: 'settings',
    title: 'Settings',
    about:
      'Settings: your account, notifications, appearance, connections, apps, tools, updates and the organization.',
    help: 'https://hotsauce.work/help/settings.html',
    intro:
      'Settings is where you set things up for yourself. Tool-specific settings live under Tools, and admins also see Organization.',
    sections: [
      {
        heading: 'Open Settings',
        body: 'Click your initials or photo at the bottom of the left bar → **Settings**, or press {key:go.settings}. It opens [Settings](/settings). On a phone, tap Apps, then Settings. In the Mac app, ⌘ , opens This Mac.',
      },
      {
        heading: 'Find a setting',
        body: 'Type in Search settings at the top of the menu (or press {key:global.search}). Everyday words work, like “dark mode”.',
      },
      {
        heading: 'Turn on notifications',
        body: '1. Open [Settings](/settings) (General).\n2. Turn on Notifications on this device and allow them when your browser asks.\n3. Press Send test notification.',
      },
      {
        heading: 'Change the app icon',
        body: '1. Open [Settings → Appearance](/settings/appearance) and find App icon.\n2. Pick Standard, Warm, Dark, Spruce, Plain or Seasonal (it changes with the season where you are).\n3. The browser tab changes at once, and so does the Dock icon in the Mac app. The pick is for this device only. An icon already on a phone’s home screen changes when the phone next checks, or when you add it again.',
      },
      {
        heading: 'Check for updates',
        body: 'Click the version block at the bottom left of Settings to open [Updates](/settings/updates), or press **Check for updates** under it to check right away. Updates shows both your Mac app and server versions, whether an update is available, and lets you restart into a ready Mac app update or update the server (admins).',
      },
      {
        heading: 'The pages',
        body: '- [General](/settings): Account and Sign out, Notifications, Keyboard (single-key shortcuts on or off) and Weather.\n- [Appearance](/settings/appearance): System, light, dark, Follow the sun or a theme you make; the app icon; Today’s sky; seasonal touches. To hear a calm sound when you finish a task, send a comment or clear Needs you, turn on Play a calm sound for small wins (off until you do, kept on this device; it uses your Dictate sound style).\n- [This Mac](/settings/mac): only in the Mac app. Open at login, menu bar icon, Needs you badge count and macOS permissions.\n- [Connections](/settings/connections): **Copy setup prompt** (one click creates a personal token and copies a pasteable setup prompt for Claude Code, Cursor or Codex), manual personal tokens, and connecting Claude, ChatGPT or Grok by signing in.\n- [Hotsauce Apps](/settings/apps): the Mac app, installing the web app, phone shortcuts, iPhone dictation, the Android app and the Chrome extension.\n- [Hotsauce 101](/settings/101): a card and short video for every app.\n- Tools → [Dictate](/settings/dictate): speech and cleanup models, offline speech model, send key and sounds, **Per-app modes** (reusable Coding, Email, Chat and custom modes auto-activated by Mac app), How I write, and on a Mac: dictation shortcut, microphone, mouse button, mode, edge glow, dictation history and connected account.\n- Tools → [Meetings](/settings/meetings): which Google calendars Meetings reads, the Chrome extension for Google Meet, and on a Mac: meeting reminders and automatic call detection. For a second account, tick its calendar and choose All meetings on this calendar to see invitations sent to that address. Shared calendars default to meetings you organize, created or are invited to, and a teammate’s calendar only ever shows those. Under a ticked calendar, Settings says how many upcoming meetings it leaves out (click Show all meetings to see them), or why Meetings can’t read it (ask its owner to share it with your sign-in address and choose See all event details, or untick it). A calendar shared as free/busy only is greyed out. A calendar missing from the list isn’t shared with the Google account you sign in with yet.\n- Tools → [Screenshots](/settings/screenshots): on a Mac, the screenshot shortcut (⌥⇧4), save folder, clipboard, save and preview choices.\n- Tools → [Breaks](/settings/breaks): screen-break reminders, interval, length, animation, end chime and working hours.\n- [Updates](/settings/updates): Mac app and workspace server versions, update status and Check for updates.\n- [What’s new](/settings/whats-new): the changes in each release. From December 1 to January 31, the Settings sidebar also links to your [Year in review](/meetings/recap).\n- Organization (admins): Workspace, Brand, People and access, AI, Data (storage and backups) and Usage. People and access has **Offline copies**: untick **Keep copies on devices for reading offline** to stop phones and computers keeping a copy of what members read.',
      },
      {
        heading: 'Move to a new address (admins)',
        body: "1. Open [Settings → Organization → Workspace](/settings/organization) and find Address.\n2. Type the new address and press Check. Each step shows a tick when it’s done, or what to do, with a copy button for values to paste elsewhere (DNS, Google, Turnstile).\n3. Press Check again after each step. When the new address reaches the server, press Switch to the new address, or, with a Clerk production instance, Switch when Clerk moves and then change the domain in Clerk.\n4. Open the new address and sign in again. Old addresses keep forwarding; Stop forwarding under Address ends that.\n5. Add AI tools that connect by signing in (Claude or ChatGPT connectors, team chat apps) again with the new address followed by /mcp. They won't sign in at the old one.",
      },
      {
        heading: 'Update a chat room’s link (admins)',
        body: '1. Open [Settings → Organization → Workspace](/settings/organization#chat-rooms) and find **Chat rooms**.\n2. Press **Update link** beside the room whose webhook or bot key changed.\n3. Paste the new Slack-compatible webhook URL and press **Save link**. Connected forms, check-ins and previously copied chat history stay intact.',
      },
      {
        heading: 'Sign out',
        body: 'Open [Settings](/settings) → Account → Sign out.',
      },
    ],
  },
  {
    slug: 'mac-app',
    title: 'Mac app',
    about:
      'The Mac app: its menus, Dock menu, menu bar bottle, dictation, call notes and screenshots.',
    help: 'https://hotsauce.work/help/mac-app.html',
    intro:
      'The Mac app puts Hotsauce in its own window and menu bar, dictates into any app, records any call and takes screenshots. Everything in this guide works in its window too; this page covers what only the Mac app has.',
    sections: [
      {
        heading: 'Get the Mac app',
        body: '1. Click your initials or photo at the bottom of the left bar → **Get the Mac app**, or open Settings → [Hotsauce Apps](/settings/apps).\n2. Open the download and drag Hotsauce into Applications. Sign in with Google when it asks: a small sign-in window opens over Hotsauce and closes itself once you press **Sign in to the Mac app**.\n3. Allow what the setup window lists: microphone, Accessibility, Location and Notifications. Help → Check Permissions… opens it again; Help → Run Setup Again… starts over without signing you out.',
      },
      {
        heading: 'The menu bar menus',
        body: '- **Hotsauce**: About, Check for Updates…, Settings… (⌘ ,), Switch Workspace…, Open at Login, Show in Menu Bar, Restart Hotsauce, Services, Hide Hotsauce, Hide Others, Show All, Quit Completely (⌥ ⌘ Q) and Quit Hotsauce (⌘ Q, which keeps it running in the menu bar).\n- **File**: Take Screenshot, Take Screenshot in 3 Seconds, Capture Last Area, Capture Scrolling Page, Open Image in Editor…, Edit Image from Clipboard, Edit Last Screenshot, Recent Screenshots (No screenshots yet until you take one), Share Screenshot, Export… (⌘ ⇧ E, the open doc as Word or PDF), Move to Folder… (⌘ ⇧ M, files the open meeting note) and Close Window.\n- **Edit**: Undo, Redo, Cut, Copy, Paste, Paste and Match Style, Delete and Select All.\n- **View**: Reload Page, Actual Size, Zoom In, Zoom Out, Present (⌥ ⌘ P, the open doc as slides) and Enter Full Screen.\n- **Go**: Back, Forward, Home, Year in Review, then every app; ⌘ 1 to ⌘ 9 open the first nine.\n- **Music**: play, pause and pick the background music.\n- **Window**: Minimize, Zoom, Hotsauce and Bring All to Front.\n- **Help**: Hotsauce Help, Why Hotsauce and Hotsauce FAQ (open those pages on hotsauce.work), Keyboard Shortcuts, Chrome Extension…, Send Feedback…, Dictate…, Check Permissions…, Run Setup Again… and Hotsauce on GitHub.',
      },
      {
        heading: 'The menu bar bottle and the Dock menu',
        body: '1. Click the bottle in the menu bar, or right-click the Hotsauce icon in the Dock.\n2. Pick New Task, Save Link (it offers the link you copied), Ask or Ramble Tasks. Recipes runs a saved Ask question.\n3. The bottle’s menu also has Needs you, Mode (Clean up, Literal or Write it out), Hotkey (which key you hold to dictate), Music and Dictate….',
      },
      {
        heading: 'Dictate in any app',
        body: 'Hold the right Option key, talk, and let go. Change the key under Hotkey, or in Settings → Tools → [Dictate](/settings/dictate).\n\nTo choose how words appear while you speak, open Settings → Tools → [Dictate](/settings/dictate) → Live text while dictating: **Floating preview** (default) shows your words live in the floating bar and pastes the cleaned text when you stop; **Live typing** types each phrase straight into the app as you speak; **Off** shows only the sound meter.\n\nTo say a few points and get a finished message in your own voice, pick Mode → Write it out in the bottle’s menu (or Mode in Settings → Tools → [Dictate](/settings/dictate)). It shapes the message for the app you’re in (a chat, an email) and pastes it at your cursor without sending it. Pick Clean up to go back. It needs AI on your workspace; with tidying set to Off in Dictate → Models you get your words as said.',
      },
      {
        heading: 'Take notes on any call',
        body: 'About a minute before a calendar meeting, a top-right card offers **Join & take notes** (opening the Google Meet, Zoom or Teams link and starting notes in one click) and **Notes only** (or **Take notes** when there is no link). When several meetings start together, one card lists them with a button each. When any call starts in Zoom, Teams, Slack, Meet or anything else, a Meeting detected card offers Take notes, or asks **Which meeting is this?** if it could be more than one. It records the whole Mac’s audio.',
      },
      {
        heading: 'Move a meeting note into a folder',
        body: 'Open the meeting note → File → Move to Folder… → pick the folder.',
      },
      {
        heading: 'Export or present a doc',
        body: 'File → Export… saves the open doc or meeting note as Word or PDF. View → Present shows it as slides; with a second display, the slides go there and your notes stay on the laptop. View → Show Transcript switches a recording meeting between your notes and its live transcript.',
      },
      {
        heading: 'Take and share a screenshot',
        body: "1. Press ⌥ ⇧ 4 (or File → Take Screenshot). Drag an area, click a window, or click the desktop for the whole screen.\n   While the screen is dimmed, R captures the last area you dragged again and T starts a 3-second timer (also File → Capture Last Area and File → Take Screenshot in 3 Seconds, or the menu bar icon → Take screenshot in 3 seconds).\n   For a page longer than the screen, press S while the screen is dimmed (or File → Capture Scrolling Page), then drag over the part that scrolls or click its window. The app scrolls to the end and joins one tall picture. Stop sooner with the shortcut again, or move the pointer off the page and click Done; Esc or Cancel keeps nothing. If the page doesn't scroll by itself, scroll it slowly yourself and click Done. Without Accessibility switched on you always scroll, and only the bar's Done and Cancel work, not the keyboard.\n2. In the preview, Edit marks it up and Share uploads it and copies a link. In the editor, P pixelates an area for good, X covers it with a solid block, and S puts a spotlight on a box by dimming the rest. The Backdrop menu in its toolbar (the framed picture button) puts the shot on a gradient with rounded corners and a shadow; No Backdrop takes it off.\n3. To mark up a picture that isn't a screenshot, use File → Open Image in Editor… or copy it and choose File → Edit Image from Clipboard. Saving makes a new file in the screenshots folder; the original is left alone. A pasted picture goes back on the clipboard with its marks when the editor closes. Photos over about 64 megapixels open scaled down.\n4. File → Edit Last Screenshot and Recent Screenshots reopen recent shots; File → Share Screenshot shares the one being edited.",
      },
      {
        heading: 'Update the Mac app',
        body: 'It updates itself: press Restart to update when it offers. Hotsauce → Check for Updates… or the version block at the bottom left of Settings ([Updates](/settings/updates)) checks now.',
      },
      {
        heading: 'Switch task layouts',
        body: 'Open Tasks → Inbox or a project. Choose View → As List (⌘⇧1) or View → As Board (⌘⇧2).\nThis changes the same preference as the List and Board buttons in Tasks.',
      },
    ],
  },
  {
    slug: 'chrome-extension',
    title: 'Chrome extension',
    about: 'The Chrome extension: notes on Google Meet calls and saving pages to Links.',
    help: 'https://hotsauce.work/help/chrome-extension.html',
    intro:
      'The Chrome extension takes notes on Google Meet calls without a bot, and saves any web page to Links.',
    sections: [
      {
        heading: 'Install it',
        body: 'Open [Chrome extension](/meetings/extension) in Meetings and follow the steps. A setup page connects it to your workspace and asks you to pin the icon.',
      },
      {
        heading: 'Take notes on a Google Meet call',
        body: '1. Join the call in Chrome. The Hotsauce icon shows a small dot.\n2. Click the icon (or press ⌥ ⇧ H, Alt+Shift+H on Windows) → Take notes. A Hotsauce tab opens beside the call.\n3. Pick a template → Start recording. Press Stop when the call ends; the notes appear in Meetings about a minute later.',
      },
      {
        heading: 'Save a page to Links',
        body: 'Click the icon on any page. It says Saved to Hotsauce, and a ✓ on the icon means it is in Links. Right-click a page or a link to save it too.',
      },
      {
        heading: 'Settings',
        body: 'Right-click the icon → Options, or click Settings at the bottom of the extension’s window.',
      },
    ],
  },
  {
    slug: 'phone',
    title: 'Phone',
    about: 'Hotsauce on a phone: install it, the bottom bar, and the Home Screen shortcuts.',
    help: 'https://hotsauce.work/help/phone-shortcuts.html',
    intro: 'Hotsauce works in your phone’s browser and as an app on your Home Screen.',
    sections: [
      {
        heading: 'Install it on your phone',
        body: 'Open Hotsauce in your phone’s browser and add it to the Home Screen (Settings → [Hotsauce Apps](/settings/apps) → Web app has an Install button).',
      },
      {
        heading: 'Find things on a phone',
        body: 'The bar at the bottom holds a few apps; Apps opens the rest, and Edit tab bar changes them. At the top of each page, **More** (the three dots) holds Share, Download, History and Delete.',
      },
      {
        heading: 'Use it with no signal',
        body: 'Once you’ve opened Hotsauce on the phone, it opens with no signal too, as you. Your tasks, notes, Today, and the docs, links and meeting notes you opened in the last 30 days open from a copy kept on the phone; the Offline bar at the top says **Showing what’s on this device, as of** the time it was kept. Search looks through that copy. Doc edits made offline say **Saved on this device** and are sent when you’re back. Docs → [Kept on this device](/docs/kept) shows how much is kept and has **Remove the copy from this device**.',
      },
      {
        heading: 'Home Screen shortcuts',
        body: 'The installed web app offers Voice note, New task, Save link, Ask and Ramble, and puts Pause and Stop controls on your lock screen while recording. For full screen-off pocket recording (with a 5-minute offline audio buffer, automatic reconnects, and Lock Screen Pause/Stop controls), use the native Android or iPhone app. Keep the app open until your recording saves. If the connection drops, reconnect and retry before closing the app. Older Android widget connections need to reconnect and opt in to recording. In the Android app, tapping Voice note (from the widget or app icon) or opening `hotsauce://record` starts the native background recorder for voice notes or in-person meetings. In the native iPhone app, connect Workspace for Today, Meetings, Tasks and Notes, plus screen-off voice notes and in-person meetings. In Meetings, tap the waveform button for a one-tap voice note or the microphone to record in person with everyone’s agreement, then Stop and save. Open a saved meeting for its notes and transcript. Tap an upcoming meeting for prep. Use + to create tasks and notes, tap a row to edit or the circle to complete a task. More holds People, workspace search, optional alerts, Dictate and disconnect controls. For limited access, use More → Connect Today only. Hold the app icon for Today, New task, Voice note (native with Workspace) or Save link in the browser. Opening the app leaves the microphone off until you tap Start or use the keyboard mic. Finish dictating before opening Voice note. Tap Start in the app to listen for the keyboard again.\n\n1. Android: press and hold the Hotsauce icon; drag one onto the Home Screen to keep it.\n2. iPhone: open Settings → [Hotsauce Apps](/settings/apps) → Phone shortcuts, pick iPhone and press Copy next to one, then paste it into an Open URLs action in Apple’s Shortcuts app.',
      },
      {
        heading: 'Save from the Share button',
        body: 'On iPhone, make a “Save to Hotsauce” shortcut with the share address from Settings → Hotsauce Apps → Phone shortcuts, then pick it from Safari’s Share button.',
      },
      {
        heading: 'Dictate on an iPhone',
        body: 'Tap the back of the iPhone, talk, and paste clean text anywhere, through Apple’s Shortcuts app.\n\n1. On the iPhone, open Settings → [Hotsauce Apps](/settings/apps) → iPhone dictation, tap **Connect an iPhone**, name it and tap **Connect**.\n2. Follow the steps it shows to make a “Dictate” shortcut: Record Audio, Get Contents of URL with the address and key it gives you (each has a **Copy** button; the key is shown once), Get Dictionary Value for text, Copy to Clipboard. Then tap **Done**.\n3. Start it with Back Tap (iPhone Settings → Accessibility → Touch → Back Tap), the Action Button (iPhone 15 Pro and newer) or Control Center.\n4. To stop an iPhone dictating, press **Disconnect** next to it in the same card.',
      },
      {
        heading: 'The Hotsauce iPhone app and its keyboard',
        body: "A keyboard, **Hotsauce Dictate**, with a big mic key that types what you say where the cursor is. It comes with the **Hotsauce** app (on TestFlight for teams that build it).\n\n1. Open the Hotsauce app, type your Hotsauce address (the one in your browser) and tap **Connect**. Sign in and tap **Allow** on the page that opens.\n2. Under **Set up the keyboard**, tap **Open Settings**, then Keyboards: turn on Hotsauce Dictate and **Allow Full Access** (the keyboard needs it to hear back from the app).\n3. In any app, hold the globe key and pick Hotsauce Dictate. Tap the mic: the first time it opens Hotsauce to start listening; go back (top left) and tap the mic again, talk, and tap it to stop. The text appears at the cursor.\n4. Hotsauce keeps listening in the background and stops after five minutes without dictating; the mic key opens it again. **Writing** picks Clean up or Exactly as said; **Recent dictations** lists what you dictated (tap one to copy it); **Disconnect** removes the iPhone's key.",
      },
    ],
  },
]

export const GUIDE_KEYS: Record<string, { mac: string; other: string }> = {
  'global.commandK': {
    mac: '⌘K',
    other: 'Ctrl+K',
  },
  'global.assistant': {
    mac: '⌘J',
    other: 'Ctrl+J',
  },
  'global.help': {
    mac: '?',
    other: '?',
  },
  'global.create': {
    mac: 'c',
    other: 'c',
  },
  'global.search': {
    mac: '/',
    other: '/',
  },
  'global.sidebar': {
    mac: '⌘\\',
    other: 'Ctrl+\\',
  },
  'global.close': {
    mac: 'Esc',
    other: 'Esc',
  },
  'docs.bold': {
    mac: '⌘B',
    other: 'Ctrl+B',
  },
  'docs.italic': {
    mac: '⌘I',
    other: 'Ctrl+I',
  },
  'docs.link': {
    mac: '⌘K',
    other: 'Ctrl+K',
  },
  'docs.find': {
    mac: '⌘F',
    other: 'Ctrl+F',
  },
  'docs.undo': {
    mac: '⌘Z',
    other: 'Ctrl+Z',
  },
  'docs.redo': {
    mac: '⇧⌘Z',
    other: 'Ctrl+Shift+Z',
  },
  'docs.wikilink': {
    mac: '[ then [',
    other: '[ then [',
  },
  'docs.code': {
    mac: '⌘E',
    other: 'Ctrl+E',
  },
  'docs.strike': {
    mac: '⇧⌘X',
    other: 'Ctrl+Shift+X',
  },
  'docs.heading': {
    mac: '⌥⌘1 or ⌥⌘2 or ⌥⌘3',
    other: 'Ctrl+Alt+1 or Ctrl+Alt+2 or Ctrl+Alt+3',
  },
  'docs.paragraph': {
    mac: '⌥⌘0',
    other: 'Ctrl+Alt+0',
  },
  'docs.numbered': {
    mac: '⇧⌘7',
    other: 'Ctrl+Shift+7',
  },
  'docs.bullets': {
    mac: '⇧⌘8',
    other: 'Ctrl+Shift+8',
  },
  'docs.checklist': {
    mac: '⇧⌘9',
    other: 'Ctrl+Shift+9',
  },
  'docs.tick': {
    mac: '⌘Enter',
    other: 'Ctrl+Enter',
  },
  'list.next': {
    mac: 'j',
    other: 'j',
  },
  'list.previous': {
    mac: 'k',
    other: 'k',
  },
  'list.open': {
    mac: 'Enter',
    other: 'Enter',
  },
  'notes.pin': {
    mac: 'p',
    other: 'p',
  },
  'notes.archive': {
    mac: 'a',
    other: 'a',
  },
  'links.done': {
    mac: 'a',
    other: 'a',
  },
  'links.original': {
    mac: 'o',
    other: 'o',
  },
  'files.upload': {
    mac: 'u',
    other: 'u',
  },
  'recording.toggle': {
    mac: 'r',
    other: 'r',
  },
  'recording.pause': {
    mac: '⌥⌘P',
    other: 'Ctrl+Alt+P',
  },
  'recording.muteMic': {
    mac: '⌥⌘M',
    other: 'Ctrl+Alt+M',
  },
  'recording.transcript': {
    mac: '⌥⌘T',
    other: 'Ctrl+Alt+T',
  },
  'recording.assist': {
    mac: '⌥⌘A',
    other: 'Ctrl+Alt+A',
  },
  'tasks.indent': {
    mac: 'Tab',
    other: 'Tab',
  },
  'tasks.outdent': {
    mac: '⇧Tab',
    other: 'Shift+Tab',
  },
  'tasks.quickAdd': {
    mac: 'q',
    other: 'q',
  },
  'tasks.next': {
    mac: 'j or ↓',
    other: 'j or ↓',
  },
  'tasks.previous': {
    mac: 'k or ↑',
    other: 'k or ↑',
  },
  'tasks.complete': {
    mac: 'x or Space',
    other: 'x or Space',
  },
  'tasks.open': {
    mac: 'Enter',
    other: 'Enter',
  },
  'tasks.edit': {
    mac: 'e',
    other: 'e',
  },
  'tasks.priority': {
    mac: '1 or 2 or 3 or 4',
    other: '1 or 2 or 3 or 4',
  },
  'tasks.dueToday': {
    mac: 't',
    other: 't',
  },
  'tasks.dueTomorrow': {
    mac: 'm',
    other: 'm',
  },
  'tasks.delete': {
    mac: 'Delete or Backspace',
    other: 'Delete or Backspace',
  },
  'clips.play': {
    mac: 'Space or k',
    other: 'Space or k',
  },
  'clips.back5': {
    mac: '←',
    other: '←',
  },
  'clips.forward5': {
    mac: '→',
    other: '→',
  },
  'clips.back10': {
    mac: 'j',
    other: 'j',
  },
  'clips.forward10': {
    mac: 'l',
    other: 'l',
  },
  'clips.faster': {
    mac: '>',
    other: '>',
  },
  'clips.slower': {
    mac: '<',
    other: '<',
  },
  'clips.fullscreen': {
    mac: 'f',
    other: 'f',
  },
  'clips.mute': {
    mac: 'm',
    other: 'm',
  },
  'tables.move': {
    mac: '↑ or ↓ or ← or →',
    other: '↑ or ↓ or ← or →',
  },
  'tables.nextCell': {
    mac: 'Tab',
    other: 'Tab',
  },
  'tables.edit': {
    mac: 'Enter or F2',
    other: 'Enter or F2',
  },
  'tables.clear': {
    mac: 'Delete',
    other: 'Delete',
  },
  'tables.undo': {
    mac: '⌘Z',
    other: 'Ctrl+Z',
  },
  'tables.redo': {
    mac: '⌘Y',
    other: 'Ctrl+Y',
  },
  'tables.selectAll': {
    mac: '⌘A',
    other: 'Ctrl+A',
  },
  'tables.save': {
    mac: '⌘S',
    other: 'Ctrl+S',
  },
  'forms.save': {
    mac: '⌘S',
    other: 'Ctrl+S',
  },
  'checkins.post': {
    mac: '⌘Enter',
    other: 'Ctrl+Enter',
  },
  'go.today': {
    mac: 'g then h',
    other: 'g then h',
  },
  'go.docs': {
    mac: 'g then d',
    other: 'g then d',
  },
  'go.meetings': {
    mac: 'g then m',
    other: 'g then m',
  },
  'go.tasks': {
    mac: 'g then t',
    other: 'g then t',
  },
  'go.notes': {
    mac: 'g then n',
    other: 'g then n',
  },
  'go.dictate': {
    mac: 'g then v',
    other: 'g then v',
  },
  'go.clips': {
    mac: 'g then c',
    other: 'g then c',
  },
  'go.checkins': {
    mac: 'g then i',
    other: 'g then i',
  },
  'go.for-you': {
    mac: 'g then y',
    other: 'g then y',
  },
  'go.boards': {
    mac: 'g then b',
    other: 'g then b',
  },
  'go.people': {
    mac: 'g then p',
    other: 'g then p',
  },
  'go.files': {
    mac: 'g then f',
    other: 'g then f',
  },
  'go.forms': {
    mac: 'g then o',
    other: 'g then o',
  },
  'go.sign': {
    mac: 'g then w',
    other: 'g then w',
  },
  'go.send': {
    mac: 'g then k',
    other: 'g then k',
  },
  'go.tables': {
    mac: 'g then e',
    other: 'g then e',
  },
  'go.links': {
    mac: 'g then l',
    other: 'g then l',
  },
  'go.briefcast': {
    mac: 'g then r',
    other: 'g then r',
  },
  'go.settings': {
    mac: 'g then s',
    other: 'g then s',
  },
}
