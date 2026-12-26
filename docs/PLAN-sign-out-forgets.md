# Sign-out forgets every member's lists

## Status

Done (December 2026). Signing out from Settings forgets every list a member's apps keep in the
page's memory, and empties the Mac app's Recipes menus.

## Problem

Several apps keep the last list they loaded in memory so coming back paints at once. Tasks was
forgotten at sign-out, but Notes (lists and labels), recipes and meeting folders were not. When
one person signed out and a teammate signed in on the same page, the teammate briefly saw the
previous person's private notes, labels, recipes and folders, and kept seeing them if their own
lists failed to load. The Mac app kept the previous person's recipe names in its menus.

## Requirements

1. After sign-out, Notes shows none of the previous member's notes or labels, even when the next
   member's lists fail to load. (`apps/notes/NotesPage.test.tsx`, "signing out")
2. After sign-out, recipes and meeting folders (and their suggestions) start empty, even when the
   next member's lists fail to load. (`components/signOutForgets.test.tsx`)
3. Inside the Mac app, sign-out tells the app an empty recipe list, so its Recipes menus empty.
   (`components/signOutForgets.test.tsx`)
4. Tasks still forgets its lists at sign-out. (`apps/tasks/TasksPage.test.tsx`, "signing out")

## Not covered here

These caches are forgotten by the Sign out button. A session that ends on its own (expired, or
signed out in another tab) goes through the sign-in code instead, which does not run this
cleanup; that is a sign-in change and is left for its own piece of work.
