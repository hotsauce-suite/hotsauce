package work.hotsauce.app.recording

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import work.hotsauce.app.R
import work.hotsauce.app.ServerStore
import work.hotsauce.app.TokenVault
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Foreground microphone service that keeps Hotsauce recording with the phone screen off/locked
 * or in another app, with Lock Screen Pause/Resume and Stop controls, a 5-minute rolling audio
 * buffer, and automatic WebSocket reconnects.
 */
class RecordingService : Service() {
    private val ring = AudioRingBuffer()
    private val dataLock = Object()
    private val running = AtomicBoolean(false)
    private val stopping = AtomicBoolean(false)
    @Volatile private var paused = false
    @Volatile private var interrupted = false
    @Volatile private var online = true
    @Volatile private var activeSocket: WebSocket? = null
    @Volatile private var socketReady = false
    @Volatile private var sessionId: String? = null
    @Volatile private var originUrl: String? = null
    @Volatile private var authToken: String? = null

    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var focusRequest: AudioFocusRequest? = null
    private var captureThread: Thread? = null
    private var streamThread: Thread? = null
    private var audioRecord: AudioRecord? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        when (action) {
            ACTION_START -> {
                val mode = RecordingMode.parse(intent.getStringExtra(EXTRA_MODE))
                val rawTitle = intent.getStringExtra(EXTRA_TITLE).orEmpty().trim()
                val title = rawTitle.ifEmpty {
                    if (mode == RecordingMode.VOICE_NOTE) "Voice note" else "In-person meeting"
                }
                val eventId = intent.getStringExtra(EXTRA_EVENT_ID)
                // Always satisfy startForegroundService()'s contract before any early exit.
                promoteToForeground(buildNotification(title, paused = false, offline = false, startedAtMs = 0L))
                if (running.get() || stopping.get()) {
                    if (!running.get() && !stopping.get()) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                    return START_NOT_STICKY
                }
                beginSession(mode, title, eventId)
            }
            ACTION_TOGGLE_PAUSE -> togglePause()
            ACTION_STOP -> beginStop(reason = null)
            ACTION_RETRY_SAVE -> retrySave()
        }
        return START_NOT_STICKY
    }

    private fun beginSession(mode: RecordingMode, title: String, eventId: String?) {
        val origin = ServerStore(this).origin
        val token = TokenVault(this).token
        if (origin == null || token == null) {
            RecordingState.update {
                it.copy(phase = RecordingPhase.ERROR, problem = "Connect this phone to Hotsauce first.")
            }
            teardownResources()
            stopSelf()
            return
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            RecordingState.update {
                it.copy(phase = RecordingPhase.ERROR, problem = "Allow microphone access to record.")
            }
            teardownResources()
            stopSelf()
            return
        }

        originUrl = origin
        authToken = token
        paused = false
        interrupted = false
        online = true
        socketReady = false
        sessionId = null
        ring.reset()
        running.set(true)
        stopping.set(false)

        val startedAt = System.currentTimeMillis()
        RecordingState.update {
            RecordingSnapshot(
                phase = RecordingPhase.STARTING,
                mode = mode,
                title = title,
                startedAtMs = startedAt,
                online = true,
            )
        }

        promoteToForeground(buildNotification(title, paused = false, offline = false, startedAtMs = startedAt))
        acquireWakeLock()
        requestAudioFocus()

        val startedMic = startMicrophoneCapture()
        if (!startedMic) {
            failAndCleanup("Couldn’t start the microphone. Check if another app is using it.")
            return
        }

        streamThread = Thread({
            runSessionLifecycle(origin, token, mode, title, eventId)
        }, "hotsauce-stream").apply { start() }
    }

    private fun runSessionLifecycle(
        origin: String,
        token: String,
        mode: RecordingMode,
        title: String,
        eventId: String?,
    ) {
        val createdId = createSession(origin, token, mode, title, eventId)
        if (!running.get() || stopping.get()) {
            // Stop was pressed while createSession was in flight: store id if created so stop can finish.
            if (createdId != null) sessionId = createdId
            return
        }
        if (createdId == null) {
            failAndCleanup("Couldn’t start recording. Check your connection and sign-in.")
            return
        }
        sessionId = createdId
        val startedAt = System.currentTimeMillis()
        RecordingState.update {
            it.copy(
                phase = if (paused) RecordingPhase.PAUSED else RecordingPhase.RECORDING,
                sessionId = createdId,
                startedAtMs = startedAt,
                problem = null,
            )
        }
        refreshNotification()

        val backoff = ReconnectBackoff()
        while (running.get() && !stopping.get()) {
            val closedByServer = runSingleSocketConnection(origin, token, createdId, backoff)
            if (closedByServer != null && RecordingProtocol.isFatalCloseCode(closedByServer)) {
                val msg = if (closedByServer == 4409) {
                    "Another device took over this recording."
                } else {
                    "This recording ended on the server."
                }
                endElsewhere(msg)
                return
            }
            if (!running.get() || stopping.get()) break
            online = false
            RecordingState.update { it.copy(online = false) }
            refreshNotification()
            try {
                Thread.sleep(backoff.nextDelayMs())
            } catch (_: InterruptedException) {
                break
            }
        }
    }

    /** Runs one WebSocket connection until it closes or fails; returns the server close code if any. */
    private fun runSingleSocketConnection(
        origin: String,
        token: String,
        id: String,
        backoff: ReconnectBackoff,
    ): Int? {
        val url = RecordingProtocol.wsUrl(origin, id)
        val request = Request.Builder().url(url).build()
        val done = Object()
        val finished = AtomicBoolean(false)
        val closeCode = AtomicReference<Int?>(null)
        val readyReceived = AtomicBoolean(false)

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(RecordingProtocol.encodeAuth(token))
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val event = RecordingProtocol.decodeServerMessage(text) ?: return
                when (event) {
                    is RecordingProtocol.ServerEvent.Ready -> {
                        backoff.reset()
                        ring.markServerResume(event.resumeFromMe)
                        socketReady = true
                        readyReceived.set(true)
                        online = true
                        webSocket.send(RecordingProtocol.encodeControl(paused))
                        RecordingState.update { it.copy(online = true, problem = null) }
                        refreshNotification()
                        synchronized(dataLock) { dataLock.notifyAll() }
                    }
                    is RecordingProtocol.ServerEvent.Segment -> {
                        RecordingState.update { snap ->
                            if (event.final) {
                                val next = if (snap.transcript.isEmpty()) event.text else "${snap.transcript}\n${event.text}"
                                snap.copy(transcript = next, partial = "")
                            } else {
                                snap.copy(partial = event.text)
                            }
                        }
                    }
                    is RecordingProtocol.ServerEvent.State -> {
                        if ((event.state == "stopped" || event.state == "saved") && running.get() && !stopping.get()) {
                            endElsewhere("This recording was stopped on another device.")
                        }
                    }
                    is RecordingProtocol.ServerEvent.Error -> {
                        RecordingState.update { it.copy(problem = event.message) }
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                closeCode.set(code)
                webSocket.close(code, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                closeCode.set(code)
                socketReady = false
                finished.set(true)
                synchronized(done) { done.notifyAll() }
                synchronized(dataLock) { dataLock.notifyAll() }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                socketReady = false
                finished.set(true)
                synchronized(done) { done.notifyAll() }
                synchronized(dataLock) { dataLock.notifyAll() }
            }
        }

        val ws = wsClient.newWebSocket(request, listener)
        activeSocket = ws

        while (!finished.get() && running.get() && !stopping.get()) {
            if (readyReceived.get() && socketReady) {
                drainRingToSocket(ws)
            }
            synchronized(dataLock) {
                if (!finished.get() && running.get() && !stopping.get() && (!socketReady || !ring.hasUnsent)) {
                    try {
                        dataLock.wait(250)
                    } catch (_: InterruptedException) {
                        // Wake up to re-check stop flag.
                    }
                }
            }
        }

        if (stopping.get() && socketReady && !finished.get()) {
            val deadline = System.currentTimeMillis() + 6_000L
            while (!finished.get() && socketReady && ring.hasUnsent && System.currentTimeMillis() < deadline) {
                drainRingToSocket(ws)
                if (ring.hasUnsent) {
                    try {
                        Thread.sleep(50)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }

        socketReady = false
        activeSocket = null
        ws.close(1000, null)
        // Wait briefly for OkHttp's writer thread to flush enqueued frames & complete close handshake.
        if (stopping.get() && !finished.get()) {
            synchronized(done) {
                if (!finished.get()) {
                    try {
                        done.wait(2_500)
                    } catch (_: InterruptedException) {
                        // Proceed to /stop.
                    }
                }
            }
        }
        return closeCode.get()
    }

    private fun drainRingToSocket(ws: WebSocket) {
        while (socketReady && ring.hasUnsent) {
            val from = ring.sentBytes
            val slices = ring.read(from)
            if (slices.isEmpty()) break
            for (slice in slices) {
                if (!socketReady) return
                val frame = RecordingProtocol.encodeAudioFrame(slice.bytes)
                val queued = ws.send(frame.toByteString(0, frame.size))
                if (!queued) return
                ring.markSent(slice.offset + slice.bytes.size)
            }
        }
    }

    private fun togglePause() {
        if (!running.get() || stopping.get()) return
        val next = !paused
        paused = next
        if (!next) {
            interrupted = false
            requestAudioFocus()
        }
        RecordingState.update {
            it.copy(
                phase = if (next) RecordingPhase.PAUSED else RecordingPhase.RECORDING,
                interrupted = if (!next) false else it.interrupted,
            )
        }
        refreshNotification()
        val ws = activeSocket
        if (ws != null && socketReady) {
            ws.send(RecordingProtocol.encodeControl(next))
        } else {
            val origin = originUrl ?: return
            val token = authToken ?: return
            val id = sessionId ?: return
            Thread {
                postJson("$origin/api/meetings/sessions/$id/${if (next) "pause" else "resume"}", token, "{}")
            }.start()
        }
    }

    /** Tears down locally without calling `/stop` when another device took over or stopped the session. */
    private fun endElsewhere(message: String) {
        if (!stopping.compareAndSet(false, true)) return
        paused = true
        running.set(false)
        synchronized(dataLock) { dataLock.notifyAll() }
        Thread({
            try {
                stopMicrophoneCapture()
                activeSocket?.close(1000, null)
                activeSocket = null
                RecordingState.update {
                    it.copy(phase = RecordingPhase.ENDED_ELSEWHERE, problem = message)
                }
                teardownResources()
            } finally {
                stopping.set(false)
                stopSelf()
            }
        }, "hotsauce-end-elsewhere").start()
    }

    private fun beginStop(reason: String?) {
        if (!stopping.compareAndSet(false, true)) return
        paused = true
        running.set(false)
        RecordingState.update {
            it.copy(phase = RecordingPhase.SAVING, problem = reason ?: it.problem)
        }
        refreshNotification()
        synchronized(dataLock) { dataLock.notifyAll() }

        Thread({
            try {
                stopMicrophoneCapture()
                try {
                    streamThread?.join(9_000)
                } catch (_: InterruptedException) {
                    // Continue to save.
                }
                val origin = originUrl
                val token = authToken
                val id = sessionId
                if (origin != null && token != null && id != null) {
                    val saved = stopSessionOnServer(origin, token, id)
                    if (saved != null) {
                        RecordingState.update {
                            it.copy(
                                phase = RecordingPhase.SAVED,
                                savedSpace = saved.first,
                                savedPath = saved.second,
                                problem = if (ring.hasUnsent) {
                                    "Saved, though the last offline seconds couldn’t reach the server."
                                } else {
                                    reason
                                },
                            )
                        }
                    } else {
                        RecordingState.update {
                            it.copy(
                                phase = RecordingPhase.ERROR,
                                problem = "The microphone is off, but the save couldn’t reach Hotsauce. Tap Retry save when connected.",
                            )
                        }
                    }
                } else {
                    RecordingState.update {
                        it.copy(phase = RecordingPhase.IDLE, problem = reason)
                    }
                }
                teardownResources()
            } finally {
                stopping.set(false)
                stopSelf()
            }
        }, "hotsauce-stop").start()
    }

    private fun retrySave() {
        val snap = RecordingState.snapshot.value
        val id = snap.sessionId ?: return
        val origin = ServerStore(this).origin ?: return
        val token = TokenVault(this).token ?: return
        RecordingState.update { it.copy(phase = RecordingPhase.SAVING, problem = null) }
        Thread({
            val saved = stopSessionOnServer(origin, token, id)
            if (saved != null) {
                RecordingState.update {
                    it.copy(
                        phase = RecordingPhase.SAVED,
                        savedSpace = saved.first,
                        savedPath = saved.second,
                        problem = null,
                    )
                }
            } else {
                RecordingState.update {
                    it.copy(
                        phase = RecordingPhase.ERROR,
                        problem = "Still couldn’t reach Hotsauce. Check your connection and retry.",
                    )
                }
            }
            stopSelf()
        }, "hotsauce-retry-save").start()
    }

    @SuppressLint("MissingPermission")
    private fun startMicrophoneCapture(): Boolean {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuf <= 0) return false
        val bufferSize = maxOf(minBuf * 2, CHUNK_BYTES * 4)

        val record = createAudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, bufferSize)
            ?: createAudioRecord(MediaRecorder.AudioSource.MIC, bufferSize)
            ?: return false

        audioRecord = record
        return try {
            record.startRecording()
            captureThread = Thread({
                val buf = ByteArray(CHUNK_BYTES)
                while (running.get()) {
                    val read = record.read(buf, 0, buf.size)
                    if (read > 0 && !paused && !interrupted) {
                        val slice = if (read == buf.size) buf else buf.copyOf(read)
                        ring.append(slice)
                        synchronized(dataLock) { dataLock.notifyAll() }
                    } else if (read < 0) {
                        break
                    }
                }
            }, "hotsauce-mic").apply { start() }
            true
        } catch (_: Exception) {
            runCatching { record.release() }
            audioRecord = null
            false
        }
    }

    @SuppressLint("MissingPermission")
    private fun createAudioRecord(source: Int, bufferSize: Int): AudioRecord? = runCatching {
        val candidate = AudioRecord(
            source,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
        )
        if (candidate.state == AudioRecord.STATE_INITIALIZED) candidate
        else {
            candidate.release()
            null
        }
    }.getOrNull()

    private fun stopMicrophoneCapture() {
        val record = audioRecord
        audioRecord = null
        if (record != null) {
            runCatching { record.stop() }
        }
        try {
            captureThread?.join(1_500)
        } catch (_: InterruptedException) {
            // Done.
        }
        captureThread = null
        if (record != null) {
            // Release only AFTER captureThread has exited record.read().
            runCatching { record.release() }
        }
    }

    private fun createSession(
        origin: String,
        token: String,
        mode: RecordingMode,
        title: String,
        eventId: String?,
    ): String? {
        val body = RecordingProtocol.createSessionBody(mode, title, TimeZone.getDefault().id, eventId)
        val raw = postJson("$origin/api/meetings/sessions", token, body) ?: return null
        return runCatching { JSONObject(raw).getString("id") }.getOrNull()
    }

    private fun stopSessionOnServer(origin: String, token: String, id: String): Pair<String, String>? {
        val raw = postJson("$origin/api/meetings/sessions/$id/stop", token, "{}") ?: return null
        return runCatching {
            val obj = JSONObject(raw)
            obj.getString("space") to obj.getString("path")
        }.getOrNull()
    }

    private fun postJson(url: String, token: String, json: String): String? = runCatching {
        val req = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .post(json.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        httpClient.newCall(req).execute().use { res ->
            if (!res.isSuccessful) return null
            res.body?.string() ?: ""
        }
    }.getOrNull()

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hotsauce:recording").apply {
            setReferenceCounted(false)
            // Matches server MAX_AGE_MS (8 hours) so a crash can never leak battery forever.
            acquire(8L * 60L * 60L * 1000L)
        }
    }

    private fun requestAudioFocus() {
        val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        audioManager = am
        focusRequest?.let { am.abandonAudioFocusRequest(it) }
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { change ->
                when (change) {
                    AudioManager.AUDIOFOCUS_LOSS,
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                    -> {
                        interrupted = true
                        RecordingState.update { it.copy(interrupted = true) }
                        refreshNotification()
                    }
                    AudioManager.AUDIOFOCUS_GAIN -> {
                        interrupted = false
                        RecordingState.update { it.copy(interrupted = false) }
                        refreshNotification()
                    }
                }
            }
            .build()
        focusRequest = req
        am.requestAudioFocus(req)
    }

    private fun failAndCleanup(message: String) {
        running.set(false)
        stopping.set(false)
        stopMicrophoneCapture()
        teardownResources()
        RecordingState.update { it.copy(phase = RecordingPhase.ERROR, problem = message) }
        stopSelf()
    }

    private fun teardownResources() {
        focusRequest?.let { req -> audioManager?.abandonAudioFocusRequest(req) }
        focusRequest = null
        wakeLock?.let { if (it.isHeld) runCatching { it.release() } }
        wakeLock = null
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onDestroy() {
        running.set(false)
        stopping.set(false)
        stopMicrophoneCapture()
        activeSocket?.cancel()
        teardownResources()
        super.onDestroy()
    }

    private fun promoteToForeground(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.recording_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.recording_channel_description)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setSound(null, null)
        }
        nm.createNotificationChannel(channel)
    }

    private fun refreshNotification() {
        val snap = RecordingState.snapshot.value
        if (!snap.isBusy) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(
            NOTIF_ID,
            buildNotification(
                title = snap.title,
                paused = snap.phase == RecordingPhase.PAUSED,
                offline = !snap.online,
                startedAtMs = snap.startedAtMs,
                saving = snap.phase == RecordingPhase.SAVING,
                interrupted = snap.interrupted,
            ),
        )
    }

    private fun buildNotification(
        title: String,
        paused: Boolean,
        offline: Boolean,
        startedAtMs: Long,
        saving: Boolean = false,
        interrupted: Boolean = false,
    ): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, RecorderActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val pauseIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, RecordingService::class.java).setAction(ACTION_TOGGLE_PAUSE),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, RecordingService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val statusText = when {
            saving -> "Saving to Hotsauce…"
            interrupted -> "Paused during call"
            paused -> "Paused"
            offline -> "Recording offline — buffering on phone"
            else -> "Recording with screen off"
        }

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mic)
            .setContentTitle(title)
            .setContentText(statusText)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)

        if (!paused && !saving && startedAtMs > 0L) {
            builder.setWhen(startedAtMs).setUsesChronometer(true)
        } else {
            builder.setUsesChronometer(false)
        }

        if (!saving) {
            builder.addAction(0, if (paused) "Resume" else "Pause", pauseIntent)
            builder.addAction(0, "Stop & save", stopIntent)
        }
        return builder.build()
    }

    companion object {
        const val ACTION_START = "work.hotsauce.app.recording.START"
        const val ACTION_TOGGLE_PAUSE = "work.hotsauce.app.recording.TOGGLE_PAUSE"
        const val ACTION_STOP = "work.hotsauce.app.recording.STOP"
        const val ACTION_RETRY_SAVE = "work.hotsauce.app.recording.RETRY_SAVE"

        const val EXTRA_MODE = "mode"
        const val EXTRA_TITLE = "title"
        const val EXTRA_EVENT_ID = "event_id"

        private const val CHANNEL_ID = "hotsauce_recording"
        private const val NOTIF_ID = 4101
        private const val SAMPLE_RATE = 16_000
        private const val CHUNK_BYTES = 3_200 // 100 ms of 16 kHz mono 16-bit PCM
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        private val httpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .followRedirects(false)
                .build()
        }

        private val wsClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(25, TimeUnit.SECONDS)
                .followRedirects(false)
                .build()
        }
    }
}
