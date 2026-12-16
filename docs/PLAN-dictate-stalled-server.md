# Dictate on a stalled server

## Status

Shipped in this PR. Found Dec 16 2026: Haven's server answered slowly (a busy process, owned by
the thread "Check recent improvements for breakage"), and each Mac dictation took about 30 s: the
stream waited its full 25 s, then the Mac sent the whole recording again to the same slow server.

## What happened

After key-up the Mac waits for the stream's result. A server that said "ready" got 25 s. When
that ran out, the Mac uploaded the recording, which the server heard and cleaned again. On the
server, the flush to Deepgram could take 10 s and the cleanup 15 s, so even a healthy process
with one slow dependency could use the Mac's whole wait.

## Requirements

- S1 A ready stream waits for the server's text 6 s plus a tenth of the recording's length,
  from 10 s to 25 s; Write it out waits at least 20 s (its writer may take 12). A stream that
  never got "ready" still gives up in 3 s (PLAN-offline A2.3). (`SpeechRouting.finishTimeout`)
- S2 A stream that said "ready" and then ran out of time means a stalled server: the Mac writes
  the dictation up itself from the same recording instead of uploading it, and uses the Mac for
  the next minute (as after a server it couldn't reach, A2.1). If the Mac can't write it up (no
  speech permission, or it heard nothing), the upload is tried as before.
  (`SpeechRouting.afterStream`, `DictationController.send`)
- S3 A stream that failed (an error from the server, a dropped connection, never ready) goes to
  the upload, unchanged.
- S4 On the server, a dictation's flush to Deepgram gives up after 3 s (meetings keep 10 s).
- S5 On the server, a streamed dictation's cleanup gets what is left of the Mac's wait after the
  flush, less a second (`streamCleanupBudgetMs`; Write it out, its writer and that writer's
  fallback cleanup included); past it, the words go back as heard, so the
  server's answer always arrives before the Mac gives up on it.

## Tests

- S1, S2, S3: `apps/dictate-mac/Tests/DictateCoreTests/SpeechRouteTests.swift`.
- S4: `apps/server/src/meetings/transcriber/deepgram.test.ts` ("a dictation whose flush never
  closes finishes within 3 s").
- S5: `apps/server/src/dictation/service.test.ts` (`streamCleanupBudgetMs`) and
  `apps/server/test/integration/dictation-stream.test.ts` ("sends the words as heard when the
  cleanup runs past its budget").
