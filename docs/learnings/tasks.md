# Tasks

- Inbox is a mixed query. A shared task assigned to the viewer can appear beside personal tasks. Check the owning space before suggesting section names or handling drops.
- Keep section names in the space even when the last card moves away. Test it by clearing the index and rebuilding from Git.
- A rename touches multiple Markdown files. Compare every affected blob under the Git writer lock and commit the catalog and tasks together. A sequence of individual edits can leave a half-renamed list.
- The Mac View menu lives in MainMenu.swift. Check the web view’s origin and route before dispatching a layout event.
