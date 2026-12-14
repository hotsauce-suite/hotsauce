# Stay signed in

## Status
Built (2026-12-14, PR #339); done once released and the Mac app is seen staying signed in. A member of Haven had to sign in again through the browser nearly every time
they opened the Mac app.

## Why it happened
Since the address-move work (0.97.0), any single 401 from the API made the web app call Clerk's
`signOut()`, which ends the session on Clerk's side for good. A 401 doesn't always mean the session
is over: a token can go stale in flight (it expires on the way, the Mac has just woken from sleep
and the page fires its catch-up calls at once, or the Mac's clock is a few seconds off the
server's). The Mac app keeps its window alive while hidden, so the first calls after it comes
forward are exactly those. One refused call signed the member out, and the next look at the window
was the sign-in page. The live-sync socket had the same weakness: one refused token stopped it
until the next sign-in.

## Requirements
- **R1** An API call the server refuses (401) is sent once more with a token minted fresh, never
  from the cache; when that succeeds, the member stays signed in and the caller gets the answer.
  Test: `api/client.test.ts` "retries a refused token once with a fresh one and stays signed in".
- **R2** A write is sent again with its body intact. Test: "sends a refused write again with its
  body".
- **R3** Only a fresh token refused too signs the member out (the session really ended, or it
  belongs to another address of the site). Test: "calls the unauthorized handler when a fresh
  token is refused too".
- **R4** The live-sync socket, refused, reconnects once with a fresh token before it gives up.
  Test: `api/client.test.ts` "reconnects once with a fresh token when its token is refused".
- **R5** Calls refused at the same moment share one fresh token. Test: "shares one fresh token
  between calls refused together".
