package work.hotsauce.app.recording

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

enum class RecordingPhase {
    IDLE,
    STARTING,
    RECORDING,
    PAUSED,
    SAVING,
    SAVED,
    ENDED_ELSEWHERE,
    ERROR,
}

/** Route native read errors and a lost recording permission through the same recovery path. */
internal inline fun readMicrophone(read: () -> Int, onFailure: () -> Unit): Int {
    val count = try {
        read()
    } catch (_: RuntimeException) {
        -1
    }
    if (count < 0) onFailure()
    return count
}

/** Retain the rolling window across service teardown. Never store credentials with the audio. */
class PendingRecording(val origin: String, val id: String, val ring: AudioRingBuffer) {
    val needsPartialConsent: Boolean get() = ring.droppedBytes > 0 && !ring.hasUnconfirmed

    fun save(
        acceptPartial: Boolean,
        upload: () -> Unit,
        finalizeSession: () -> Pair<String, String>?,
    ): Pair<String, String>? {
        if (ring.hasUnconfirmed) upload()
        if (ring.hasUnconfirmed || (needsPartialConsent && !acceptPartial)) return null
        return finalizeSession()
    }
}

data class RecordingSnapshot(
    val phase: RecordingPhase = RecordingPhase.IDLE,
    val mode: RecordingMode = RecordingMode.VOICE_NOTE,
    val title: String = "Voice note",
    val sessionId: String? = null,
    val startedAtMs: Long = 0L,
    val online: Boolean = true,
    val interrupted: Boolean = false,
    val transcript: String = "",
    val partial: String = "",
    val savedSpace: String? = null,
    val savedPath: String? = null,
    val problem: String? = null,
    val microphoneFailed: Boolean = false,
    val needsReconnect: Boolean = false,
    val pendingSave: PendingRecording? = null,
) {
    fun microphoneStopped() = copy(
        phase = RecordingPhase.PAUSED,
        microphoneFailed = true,
        problem = "Microphone stopped. Tap Resume to retry or Stop to save what was recorded.",
    )

    val isLive: Boolean get() = phase == RecordingPhase.RECORDING || phase == RecordingPhase.PAUSED
    val isBusy: Boolean get() = phase == RecordingPhase.STARTING || isLive || phase == RecordingPhase.SAVING
}

/** Shared observable recording state between [RecordingService] and [RecorderActivity]. */
object RecordingState {
    private val _snapshot = MutableStateFlow(RecordingSnapshot())
    val snapshot: StateFlow<RecordingSnapshot> = _snapshot.asStateFlow()

    fun update(transform: (RecordingSnapshot) -> RecordingSnapshot) {
        _snapshot.update(transform)
    }

    fun reset() {
        _snapshot.value = RecordingSnapshot()
    }
}
