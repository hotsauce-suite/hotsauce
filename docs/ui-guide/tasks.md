---
about: Add, plan, assign and delete to-dos in Tasks.
help: https://hotsauce.work/help/tasks.html
---
# Tasks

Tasks is your to-do list, with due dates, projects and the team’s shared tasks.

## Find Tasks

1. Click Tasks in the left bar, or press {key:go.tasks}. It opens the [Inbox](/tasks).
2. The sidebar has New task, [Today](/tasks/today), [Upcoming](/tasks/upcoming), [All tasks](/tasks/all), [Done](/tasks/done), Projects and [Import from Todoist](/tasks/import).

## Add a task

1. Press {key:tasks.quickAdd} (or New task) and type it. Words like “tomorrow 3pm”, “p1” or “#project” set the date, priority and project.
2. Press Enter.
3. To say tasks out loud instead, choose **Ramble** (the mic beside Add task, or in the New task form). Talk, choose **Stop**, untick any you don’t want and add the rest. Name a section, such as “put that under House”, to file a task there; only sections the list already has are used (Inbox and projects have sections; Today, Upcoming and All don't). Ramble inside a project adds tasks to that project unless you name another.

## Link a task to a page or person

1. In quick add, or in an open task's title or notes, type `[[` and start typing a name.
2. Pick a person, meeting, doc, task, note, board, table, file, saved link or clip.
3. Click away from the box. The name is now a link; click it to open it. To change it, click the text beside it.

## Use sections in List or Board

1. Open [Inbox](/tasks) or a project. Choose **Add section**, type a name and press Enter.
2. Choose **Board** to see a column for each section. **No section** comes first. The board uses the full width of the page, so a wide screen shows more columns; scroll sideways for the rest, or swipe on a phone. Choose **List** to stack the same groups vertically. Each list remembers your view across devices.
3. Choose **+ Add task** in a column, or type `Send the deck fri /In_review` to add it to In review. Use the Section picker for names with punctuation.
4. Drag a card to a new position or column. With a keyboard, open a task, tab to **Section**, enter the name and press Enter. Clear that field to move it to No section.
5. Use the section’s **•••** menu to rename, move or delete it. Deleting a section keeps its tasks in No section. Drag a column heading to change the column order.

Everyone in a Team project shares its sections. Your layout choice stays private. Tasks assigned to you in Team without a project appear in Team Inbox. Todoist imports keep task sections separate from labels.
Section changes appear in other open sessions without reloading. If someone changes the list
while you rename or remove a section, the edit stops and refreshes the list so you can try again.

## Use subtasks

1. Open a task, type a name in **Add a subtask**, and press **Add**. Each subtask is a separate task, with its own notes, due date and assignee. There is one level of subtasks.
2. In List or Board, the done/total button expands the children. Your browser remembers expanded families. Tick a child inline, or click its title to open it. In the parent’s detail, drag children by their grips to reorder them.
3. In Inbox or a project List, select a row with {key:tasks.next} or {key:tasks.previous}, then press {key:tasks.indent} to make it a child of the preceding top-level task. {key:tasks.outdent} makes the selected child a separate task. Tab keeps moving focus normally when a control has focus.
4. **Parent task** in task detail also attaches or detaches a child. Children follow their parent’s project and section. Make them separate tasks before changing between Personal and Team.
5. Completing a parent completes its open children. **Undo** restores only the fields that completion changed, keeping later edits and children that were already done. Completing a repeating parent moves it to the next date and reopens its children.
6. Today and Upcoming show a dated child on its own date. Undated children stay below a visible parent. Deleting a parent sends its children to the trash too.

## Import subtasks from Todoist

API imports resolve parent IDs even when children arrive first. Deeper Todoist families become one level under their top task. CSV indentation becomes parent relationships. Importing again updates matching tasks and adds new ones; tasks missing from that import remain here. CSV rows without an ID use a deterministic reference based on project, section, parent title and content, so renaming such a row is a new task.

## Set a due date

- Select a task in the list, then press {key:tasks.dueToday} for today or {key:tasks.dueTomorrow} for tomorrow.
- Or open the task ({key:tasks.open}) and set Due. Repeat makes it come back.
- {key:tasks.priority} sets priority 1 to 4.

## Complete a task

Tick its circle, or select it and press {key:tasks.complete}. Undo appears for a moment. Done tasks are in [Done](/tasks/done); tick again to reopen one.

## Rename a task

Select it and press {key:tasks.edit}, or open it and change the Title.

## Move a task to another project or to Team

1. Open the task.
2. Change Project to move it to another project.
3. Change Space to move it between Personal and Team. Only a team task can be assigned to someone else.

## Share a task with the team

Move it to Team (above), then set Assignee. Team tasks have comments at the bottom where you can @mention someone.

## Delete a task

1. Open the task → **More** (top right of the task) → **Delete task** → Delete. Or select it in the list and press {key:tasks.delete}, then Delete.
2. It goes to the space’s trash, and its history stays.

## Restore a deleted task

There is no Undo or Trash screen for a deleted task. Ask Ask (press {key:global.assistant}) “bring back the task I deleted called …” and it puts it back where it was. (Undo on the message at the bottom of the screen takes back ticking a task off.) Tasks put away by a tidy-up come back from **More** → **Recently tidied**.

## Tidy up old tasks

1. When you have five or more tasks you made over 30 days ago with no date, a line at the top of Inbox says so. Click **Review**, or open **More** (⋯, top right) → **Tidy up…** at any time.
2. Every task in the list is ticked. Untick any you want to keep, then click **Move to Trash**.
3. **Undo** on the message at the bottom brings them back. Later, **More** → **Recently tidied** → **Bring back** does it for 30 days.
4. **Not now** hides the line for 30 days. Tasks with a date, repeating tasks, tasks given to someone else, tasks with comments and tasks with subtasks are never suggested.

## Move around the list

{key:tasks.next} next task, {key:tasks.previous} previous task, {key:tasks.open} open it.

## Attach a file

Open the task → **Attach a file**.
