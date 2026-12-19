package work.hotsauce.app.recording

/**
 * Rolling PCM16 audio buffer (default 5 minutes at 16 kHz mono = 9.6 MB) so brief Wi-Fi/cell
 * drops while the Android phone is locked in a pocket never lose audio or abort recording.
 */
class AudioRingBuffer(private val maxBytes: Int = DEFAULT_MAX_BYTES) {
    init {
        require(maxBytes > 0) { "maxBytes must be positive" }
    }

    data class Slice(val offset: Long, val bytes: ByteArray)

    private class Chunk(val offset: Long, val bytes: ByteArray) {
        val end: Long get() = offset + bytes.size
    }

    private val lock = Any()
    private val chunks = ArrayDeque<Chunk>()
    private var totalBuffered = 0
    private var captured = 0L
    private var dropped = 0L
    private var confirmed = 0L
    private var sent = 0L

    val capturedBytes: Long get() = synchronized(lock) { captured }
    val droppedBytes: Long get() = synchronized(lock) { dropped }
    val confirmedBytes: Long get() = synchronized(lock) { confirmed }
    val sentBytes: Long get() = synchronized(lock) { sent }
    val hasUnsent: Boolean get() = synchronized(lock) { sent < captured }
    // A successful OkHttp send only queues audio. Stop needs the server's actual offset.
    val hasUnconfirmed: Boolean get() = synchronized(lock) { confirmed < captured }

    /**
     * Appends PCM16 bytes from the microphone and evicts oldest bytes beyond [maxBytes].
     * Eviction never inflates [droppedBytes] while online; any actual unretained gap is computed
     * when reconciling with the server's `resumeFrom` on reconnect.
     */
    fun append(pcm: ByteArray): Long {
        if (pcm.isEmpty()) return capturedBytes
        val copy = pcm.copyOf()
        synchronized(lock) {
            val offset = captured
            chunks.addLast(Chunk(offset, copy))
            totalBuffered += copy.size
            captured += copy.size
            while (totalBuffered > maxBytes && chunks.isNotEmpty()) {
                val oldest = chunks.first()
                val overflow = totalBuffered - maxBytes
                if (oldest.bytes.size <= overflow) {
                    chunks.removeFirst()
                    totalBuffered -= oldest.bytes.size
                } else {
                    val trimmed = oldest.bytes.copyOfRange(overflow, oldest.bytes.size)
                    val cutEnd = oldest.offset + overflow
                    chunks.removeFirst()
                    chunks.addFirst(Chunk(cutEnd, trimmed))
                    totalBuffered -= overflow
                    break
                }
            }
            return captured
        }
    }

    /**
     * Reconciles with the server's `resumeFrom.me` count on WebSocket `ready`.
     * If an outage outlasted [maxBytes], adds the actual unretained gap to [droppedBytes]
     * and returns the earliest retained offset to replay from.
     */
    fun markServerResume(serverBytes: Long): Long = synchronized(lock) {
        var localOffset = maxOf(0L, serverBytes) + dropped
        val earliest = chunks.firstOrNull()?.offset
        if (earliest != null && localOffset < earliest) {
            dropped += earliest - localOffset
            localOffset = earliest
        } else if (earliest == null && localOffset < captured) {
            dropped += captured - localOffset
            localOffset = captured
        }
        confirmed = localOffset
        sent = localOffset
        if (localOffset > captured) captured = localOffset
        localOffset
    }

    /** Reads buffered bytes starting at [from], split into frames no larger than [maxChunkBytes]. */
    fun read(from: Long, maxChunkBytes: Int = MAX_FRAME_PAYLOAD_BYTES): List<Slice> {
        require(maxChunkBytes > 0) { "maxChunkBytes must be positive" }
        synchronized(lock) {
            if (from >= captured) return emptyList()
            val out = ArrayList<Slice>()
            for (chunk in chunks) {
                if (chunk.end <= from) continue
                val start = maxOf(chunk.offset, from)
                var cursor = (start - chunk.offset).toInt()
                while (cursor < chunk.bytes.size) {
                    val end = minOf(chunk.bytes.size, cursor + maxChunkBytes)
                    out.add(Slice(chunk.offset + cursor, chunk.bytes.copyOfRange(cursor, end)))
                    cursor = end
                }
            }
            return out
        }
    }

    fun markSent(upTo: Long) = synchronized(lock) {
        if (upTo > sent) sent = upTo
    }

    fun reset() = synchronized(lock) {
        chunks.clear()
        totalBuffered = 0
        captured = 0L
        dropped = 0L
        confirmed = 0L
        sent = 0L
    }

    companion object {
        const val DEFAULT_MAX_BYTES = 5 * 60 * 32_000
        const val MAX_FRAME_PAYLOAD_BYTES = 32_000
    }
}

/** Exponential reconnect backoff (500 ms -> 15 s) for background WebSocket recovery. */
class ReconnectBackoff(
    private val baseMs: Long = 500L,
    private val maxMs: Long = 15_000L,
) {
    private var attempt = 0

    fun nextDelayMs(): Long {
        val shift = minOf(attempt, 16)
        val delay = minOf(maxMs, baseMs shl shift)
        attempt = minOf(attempt + 1, 16)
        return delay
    }

    fun reset() {
        attempt = 0
    }
}
