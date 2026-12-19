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
) {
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
