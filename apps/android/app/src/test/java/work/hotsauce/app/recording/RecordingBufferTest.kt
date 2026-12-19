package work.hotsauce.app.recording

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import work.hotsauce.app.LauncherActivity

class RecordingBufferTest {
    @Test
    fun ringBufferAppendsReplaysAndTracksUnsent() {
        val ring = AudioRingBuffer(maxBytes = 100)
        val a = ByteArray(30) { 1 }
        val b = ByteArray(40) { 2 }
        assertEquals(30L, ring.append(a))
        assertEquals(70L, ring.append(b))
        assertTrue(ring.hasUnsent)

        val resumeAt = ring.markServerResume(20L)
        assertEquals(20L, resumeAt)
        val slices = ring.read(from = resumeAt, maxChunkBytes = 25)
        val joined = slices.fold(ByteArray(0)) { acc, s -> acc + s.bytes }
        assertEquals(50, joined.size)
        assertArrayEquals(ByteArray(10) { 1 } + ByteArray(40) { 2 }, joined)
        assertTrue(slices.all { it.bytes.size <= 25 })

        ring.markSent(70L)
        assertFalse(ring.hasUnsent)
    }

    @Test
    fun ringBufferTracksDroppedGapOnlyWhenOutageExceedsWindow() {
        val ring = AudioRingBuffer(maxBytes = 50)
        ring.append(ByteArray(30) { 1 })
        ring.append(ByteArray(30) { 2 })
        ring.append(ByteArray(20) { 3 })
        assertEquals(80L, ring.capturedBytes)
        assertEquals(0L, ring.droppedBytes)

        val resumeAt = ring.markServerResume(0L)
        assertEquals(30L, resumeAt)
        assertEquals(30L, ring.droppedBytes)
        val slices = ring.read(from = resumeAt)
        val joined = slices.fold(ByteArray(0)) { acc, s -> acc + s.bytes }
        assertArrayEquals(ByteArray(30) { 2 } + ByteArray(20) { 3 }, joined)
    }

    @Test
    fun longOnlineRecordingPastRingWindowReplaysOfflineAudioCleanly() {
        val ring = AudioRingBuffer(maxBytes = 50)
        ring.append(ByteArray(60) { 1 })
        ring.markSent(60L)
        ring.append(ByteArray(60) { 2 })
        ring.markSent(120L)
        ring.append(ByteArray(25) { 3 })
        assertEquals(145L, ring.capturedBytes)
        assertEquals(0L, ring.droppedBytes)

        val resumeAt = ring.markServerResume(120L)
        assertEquals(120L, resumeAt)
        assertEquals(0L, ring.droppedBytes)
        val slices = ring.read(from = resumeAt)
        val joined = slices.fold(ByteArray(0)) { acc, s -> acc + s.bytes }
        assertArrayEquals(ByteArray(25) { 3 }, joined)
    }

    @Test
    fun stopAndRetryRequireAcknowledgedAudioBeforeFinalization() {
        val ring = AudioRingBuffer()
        val pending = PendingRecording("https://hs.example.com", "s1", ring)
        ring.append(ByteArray(32_000) { 1 })
        ring.markServerResume(32_000L)
        ring.append(ByteArray(32_000) { 2 })
        val saved = "space" to "path"
        val offline = pending.save(false, upload = { ring.markSent(64_000L) }) {
            error("A queued frame isn't a server acknowledgement")
        }
        assertEquals(null, offline)
        assertFalse(ring.hasUnsent)
        assertTrue(ring.hasUnconfirmed)

        val snapshot = RecordingSnapshot(phase = RecordingPhase.ERROR, pendingSave = pending)
        val retry = snapshot.pendingSave!!.save(false, upload = {
            val resume = ring.markServerResume(40_000L)
            assertArrayEquals(ByteArray(24_000) { 2 }, ring.read(resume).single().bytes)
            ring.markSent(64_000L)
            val ack = RecordingProtocol.decodeServerMessage("""{"type":"synced","resumeFrom":{"me":64000}}""")
            ring.markServerResume((ack as RecordingProtocol.ServerEvent.Synced).resumeFromMe)
        }) { saved }
        assertEquals(saved, retry)
        assertFalse(ring.hasUnconfirmed)
        assertEquals(null, RecordingProtocol.decodeServerMessage("""{"type":"synced"}"""))
        assertEquals(saved, pending.save(false, upload = { error("Audio already confirmed") }) { saved })
    }

    @Test
    fun aGapOutsideTheRingWindowRequiresExplicitConsent() {
        val ring = AudioRingBuffer(maxBytes = 10)
        ring.append(ByteArray(20))
        val pending = PendingRecording("https://hs.example.com", "s1", ring)
        val result = pending.save(false, upload = {
            ring.markServerResume(0L)
            ring.markServerResume(10L)
        }) { error("Wait for consent") }
        assertEquals(null, result)
        assertTrue(pending.needsPartialConsent)
        val saved = "space" to "path"
        assertEquals(saved, pending.save(true, upload = { error("Already confirmed") }) { saved })
    }

    @Test
    fun aFailedMicrophoneReadLeavesTheSessionPausedForRecovery() {
        val snap = RecordingSnapshot(phase = RecordingPhase.RECORDING, sessionId = "session")
        var failed = snap
        val result = readMicrophone({ -6 }) { failed = failed.microphoneStopped() }
        assertEquals(-6, result)
        assertEquals(RecordingPhase.PAUSED, failed.phase)
        assertTrue(failed.microphoneFailed)
        assertTrue(failed.problem!!.contains("Resume"))
        assertEquals(snap.sessionId, failed.sessionId)
    }

    @Test
    fun reconnectBackoffGrowsAndResets() {
        val backoff = ReconnectBackoff(baseMs = 500L, maxMs = 4_000L)
        assertEquals(500L, backoff.nextDelayMs())
        assertEquals(1_000L, backoff.nextDelayMs())
        assertEquals(2_000L, backoff.nextDelayMs())
        assertEquals(4_000L, backoff.nextDelayMs())
        assertEquals(4_000L, backoff.nextDelayMs())
        backoff.reset()
        assertEquals(500L, backoff.nextDelayMs())
    }

    @Test
    fun launcherSafePathAllowsSavedMeetingPathsAndBlocksTraversal() {
        assertTrue(LauncherActivity.isSafePath("/today"))
        assertTrue(LauncherActivity.isSafePath("/meetings/alice/meetings/2026/12/2026-12-18-voice-note.md"))
        assertTrue(LauncherActivity.isSafePath("/meetings/alice/Team%20Folder/sync.md"))
        assertFalse(LauncherActivity.isSafePath("/meetings/../etc/passwd"))
        assertFalse(LauncherActivity.isSafePath("/meetings/%2e%2e/secret"))
        assertFalse(LauncherActivity.isSafePath("/meetings/%2E%2E/secret"))
        assertFalse(LauncherActivity.isSafePath("/meetings/%2f/secret"))
        assertFalse(LauncherActivity.isSafePath("/meetings/%5csecret"))
        assertFalse(LauncherActivity.isSafePath("/meetings/%ZZbad"))
        assertFalse(LauncherActivity.isSafePath("//evil.example/phish"))
    }

    @Test
    fun recordingProtocolEncodesAndDecodesMessages() {
        assertArrayEquals(byteArrayOf(0, 10, 20), RecordingProtocol.encodeAudioFrame(byteArrayOf(10, 20)))
        assertEquals("{\"type\":\"pause\"}", RecordingProtocol.encodeControl(true))
        assertEquals("{\"type\":\"resume\"}", RecordingProtocol.encodeControl(false))
        assertEquals("wss://hs.example.com/ws/meetings/abc", RecordingProtocol.wsUrl("https://hs.example.com/", "abc"))
        assertEquals("ws://localhost:3000/ws/meetings/abc", RecordingProtocol.wsUrl("http://localhost:3000", "abc"))
        assertTrue(RecordingProtocol.isFatalCloseCode(4401))
        assertTrue(RecordingProtocol.isFatalCloseCode(4409))
        assertFalse(RecordingProtocol.isFatalCloseCode(1006))

        val voiceBody = JSONObject(RecordingProtocol.createSessionBody(RecordingMode.VOICE_NOTE, "", "America/Los_Angeles"))
        assertEquals("voice-note", voiceBody.getString("template"))
        assertEquals("America/Los_Angeles", voiceBody.getString("tz"))

        val meetingBody = JSONObject(RecordingProtocol.createSessionBody(RecordingMode.MEETING, "Standup", "UTC", "ev-1"))
        assertEquals("Standup", meetingBody.getString("title"))
        assertEquals("ev-1", meetingBody.getString("calendarEventId"))
        assertFalse(meetingBody.has("template"))

        assertEquals(
            RecordingProtocol.ServerEvent.Ready(6400L),
            RecordingProtocol.decodeServerMessage("""{"type":"ready","sessionId":"s1","resumeFrom":{"me":6400,"them":0}}"""),
        )
        assertEquals(
            RecordingProtocol.ServerEvent.Segment("hello", true),
            RecordingProtocol.decodeServerMessage("""{"type":"segment","segment":{"text":"hello","final":true}}"""),
        )
        assertEquals(
            RecordingProtocol.ServerEvent.State("paused"),
            RecordingProtocol.decodeServerMessage("""{"type":"state","state":"paused"}"""),
        )
        assertEquals(
            RecordingProtocol.ServerEvent.Error("oops"),
            RecordingProtocol.decodeServerMessage("""{"type":"error","message":"oops"}"""),
        )
    }
}
