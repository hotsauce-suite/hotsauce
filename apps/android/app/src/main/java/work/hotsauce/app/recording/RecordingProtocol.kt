package work.hotsauce.app.recording

import org.json.JSONObject

enum class RecordingMode(val wireValue: String) {
    VOICE_NOTE("voice-note"),
    MEETING("meeting"),
    ;

    companion object {
        fun parse(raw: String?): RecordingMode =
            if (raw == "meeting") MEETING else VOICE_NOTE
    }
}

/** Wire protocol helpers for `/ws/meetings/:id` and session lifecycle requests. */
object RecordingProtocol {
    val FATAL_CLOSE_CODES = setOf(4401, 4403, 4404, 4409)

    sealed class ServerEvent {
        data class Ready(val resumeFromMe: Long) : ServerEvent()
        data class Synced(val resumeFromMe: Long) : ServerEvent()
        data class Segment(val text: String, val final: Boolean) : ServerEvent()
        data class State(val state: String) : ServerEvent()
        data class Error(val message: String) : ServerEvent()
    }

    /** Prepends track byte `0` ("me") in front of 16 kHz mono PCM16 bytes. */
    fun encodeAudioFrame(pcm: ByteArray): ByteArray {
        val frame = ByteArray(pcm.size + 1)
        frame[0] = 0
        System.arraycopy(pcm, 0, frame, 1, pcm.size)
        return frame
    }

    const val SYNC = """{"type":"sync"}"""

    fun encodeAuth(token: String): String =
        JSONObject().put("type", "auth").put("token", token).toString()

    fun encodeControl(paused: Boolean): String =
        JSONObject().put("type", if (paused) "pause" else "resume").toString()

    fun createSessionBody(
        mode: RecordingMode,
        title: String,
        tz: String,
        calendarEventId: String? = null,
    ): String {
        val body = JSONObject().put("tz", tz)
        if (mode == RecordingMode.VOICE_NOTE) {
            body.put("template", "voice-note")
        } else {
            val cleanTitle = title.trim().take(200)
            if (cleanTitle.isNotEmpty()) body.put("title", cleanTitle)
            val cleanEvent = calendarEventId?.trim()?.takeIf { it.isNotEmpty() }
            if (cleanEvent != null) body.put("calendarEventId", cleanEvent)
        }
        return body.toString()
    }

    fun wsUrl(origin: String, sessionId: String): String {
        val clean = origin.trimEnd('/')
        val wsOrigin = when {
            clean.startsWith("https://") -> "wss://" + clean.removePrefix("https://")
            clean.startsWith("http://") -> "ws://" + clean.removePrefix("http://")
            else -> "wss://$clean"
        }
        return "$wsOrigin/ws/meetings/$sessionId"
    }

    fun isFatalCloseCode(code: Int): Boolean = code in FATAL_CLOSE_CODES

    fun decodeServerMessage(text: String): ServerEvent? = runCatching {
        val obj = JSONObject(text)
        when (obj.optString("type")) {
            "ready" -> {
                val resume = obj.optJSONObject("resumeFrom")
                val me = resume?.optLong("me", 0L) ?: 0L
                ServerEvent.Ready(maxOf(0L, me))
            }
            "synced" -> {
                val me = obj.optJSONObject("resumeFrom")?.optLong("me", -1L) ?: return null
                if (me < 0) return null
                ServerEvent.Synced(me)
            }
            "segment" -> {
                val seg = obj.optJSONObject("segment") ?: return null
                ServerEvent.Segment(
                    text = seg.optString("text", ""),
                    final = seg.optBoolean("final", false),
                )
            }
            "state" -> {
                val state = obj.optString("state", "")
                if (state.isEmpty()) null else ServerEvent.State(state)
            }
            "error" -> ServerEvent.Error(obj.optString("message", "Server error"))
            else -> null
        }
    }.getOrNull()
}
