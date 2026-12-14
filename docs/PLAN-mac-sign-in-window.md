# Plan: sign in to the Mac app without leaving it

## Status

In progress (2026-12-14). Thread "Keep Google sign-in inside the app".

## Why

Morgan: "can we make hotsauce sign in with google happen directly in the app and not kick out to a
browser". Today the Mac app's sign-in page opens the default browser at `/desktop/connect`, the
member clicks there, and the browser bounces back through `hearth://auth/callback`.

Google refuses OAuth inside an app's own web view ("disallowed_useragent"), so Google's page can't
load in the suite window. Apple's `ASWebAuthenticationSession` is the allowed middle ground: a
small sign-in window that belongs to the app, uses the browser's existing sign-ins, and closes
itself on the callback. The phones already work this way: the Android app is Chrome itself (a
Trusted Web Activity) and the iPhone app already uses `ASWebAuthenticationSession`.

## Decisions (Morgan's answers, 2026-12-14; recommendations taken while waiting)

1. Apple's attached sign-in window, not Google in the main window (Google blocks that).
2. Keep the "Sign in to the Mac app as …?" click inside it: it is what stops a link from signing
   the Mac in as someone else.
3. The button says "Sign in with Google".
4. If the window won't open, fall back to the browser hop.

## Requirements

- **M1** Pressing Sign in (the sign-in page, the setup window, or a Google sign-in link in the
  window) opens `/desktop/connect?state=…` in `ASWebAuthenticationSession`, attached to the key
  window, sharing the browser's sign-ins, not in the default browser.
- **M2** The window closes itself on `hearth://auth/callback`; the app accepts it only with this
  sign-in's state, within 10 minutes (`BrowserSignIn.sheetOutcome`), then finishes in the main
  window through `/desktop/finish` as before. Test: `BrowserSignInTests`.
- **M3** Closing the window says nothing; a wrong or late callback, or an error, says the sign-in
  didn't finish. Test: `BrowserSignInTests`.
- **M4** If macOS won't open the window, the app opens the default browser, as before.
- **W1** In an app that has the window (the `hotsauceSignInSheet` bridge), the sign-in page shows
  "Sign in with Google" and talks about a sign-in window, never the browser. Test:
  `SignInRoute.test.tsx`.
- **W2** An older app (only `hearthSignIn`) keeps "Sign in with your browser". Test:
  `SignInRoute.test.tsx`.
- **S1** Nothing about the ticket changes: one click to issue it, single use, 60 s, never in a URL
  the main window loads. Tests: `Desktop.test.tsx`, server desktop ticket tests (unchanged).

## Not changing

Server, Clerk and Google settings; the iPhone and Android apps.

## Needs Morgan

One real sign-in on his Mac after the next Mac app build (signed out → Sign in with Google → the
window → Sign in to the Mac app → Today).
