# Moving an instance to a new address

- **Clerk's Change domain signs everyone out, admins included, at the moment you confirm.** So a
  move can't be "change Clerk, then press Switch in Settings": nobody could sign in to press it.
  The fix is to arm the switch first and let the server poll Clerk's Frontend API
  (`https://clerk.<host>/v1/environment`, `display_config.home_url`) and switch itself.
- **A live publishable key is predictable.** `pk_live_` + base64(`<frontend host>$`). When the
  frontend host is `clerk.<current host>`, the new key is the same shape for the new host; anything
  else needs the admin to paste it.
- **The environment always wins, except here.** A move saved in Settings overrides exactly three
  keys (`PUBLIC_URL`, `LEGACY_HOSTS`, `CLERK_PUBLISHABLE_KEY`). Every override needs an escape hatch
  the host controls (`HOTSAUCE_IGNORE_ADDRESS_MOVE=true`), because a bad override can lock everyone
  out of the page that would undo it.
- **Check "would it start?" before arming, not after.** Once Clerk moves, a problem found at switch
  time can't be fixed from the UI. Dry-run `saveMove` + `nextConfigProblems` + undo at arm time.
- **Re-read state after every await in a poller.** The admin can call off or re-arm while the Clerk
  request is in flight; compare `since`/`url` before acting. Keep one watcher per server (a WeakMap
  keyed by the store), and nudge it with `tick()` instead of starting another.
- **Use `hostname`, not `host`,** for anything compared with `LEGACY_HOSTS`: a port sneaks in otherwise.
- **Old-host forwards are 302 + no-store,** not 301: browsers cache a 301 forever, which makes
  moving back impossible.
- **Backups were keyed by the address**, so a move silently started a new backup folder. The folder
  is now remembered on the volume (`org/backup-folder`) the first time a backup runs.
- **Don't run a QA server on 3999 while e2e runs**: Playwright reuses whatever answers there.
- `emailDomainOf` must return null for IPs and one-word hosts, or the page offers "@0.1" addresses.
