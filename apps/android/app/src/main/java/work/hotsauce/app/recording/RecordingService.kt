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
import android.os.Handler
import android.os.IBinder
import android.os.Looper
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
import java.util.concurrent.CountDownLatch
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
    private val reconnectLock = Object()
    private val main = Handler(Looper.getMainLooper())
    private val running = AtomicBoolean(false)
    private val stopping = AtomicBoolean(false)
    @Volatile private var paused = false
    @Volatile private var interrupted = false
    @Volatile private var needsReconnect = false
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
                    refreshNotification()
                    return START_NOT_STICKY
                }
                if (RecordingState.snapshot.value.pendingSave != null) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }
                beginSession(mode, title, eventId)
            }
            ACTION_TOGGLE_PAUSE -> togglePause()
            ACTION_STOP -> if (running.get()) beginStop()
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
        needsReconnect = false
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
            failAndCleanup(
                if (needsReconnect) "Reconnect this phone to allow recording."
                else "Couldn’t start recording. Check your connection and sign-in.",
            )
            return
        }
        sessionId = createdId
        val startedAt = System.currentTimeMillis()
        RecordingState.update {
            if (stopping.get()) return@update it
            it.copy(
                phase = if (paused) RecordingPhase.PAUSED else RecordingPhase.RECORDING,
                sessionId = createdId,
                startedAtMs = startedAt,
                problem = if (it.microphoneFailed) it.problem else null,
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
            RecordingState.update { it.copy(online = false) }
            refreshNotification()
            try {
                synchronized(reconnectLock) {
                    if (running.get() && !stopping.get()) reconnectLock.wait(backoff.nextDelayMs())
                }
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
        val done = CountDownLatch(1)
        val acknowledged = AtomicReference<Long?>(null)
        val finished = AtomicBoolean(false)
        val closeCode = AtomicReference<Int?>(null)
        val readyReceived = AtomicBoolean(false)

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(RecordingProtocol.encodeAuth(token))
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (finished.get()) return
                val event = RecordingProtocol.decodeServerMessage(text) ?: return
                when (event) {
                    is RecordingProtocol.ServerEvent.Ready -> {
                        backoff.reset()
                        ring.markServerResume(event.resumeFromMe)
                        socketReady = true
                        readyReceived.set(true)
                        if (running.get()) webSocket.send(RecordingProtocol.encodeControl(paused))
                        RecordingState.update { it.copy(online = true, problem = if (it.microphoneFailed) it.problem else null) }
                        refreshNotification()
                        synchronized(dataLock) { dataLock.notifyAll() }
                    }
                    is RecordingProtocol.ServerEvent.Synced -> {
                        acknowledged.set(event.resumeFromMe)
                        done.countDown()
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
                        RecordingState.update { if (it.microphoneFailed) it else it.copy(problem = event.message) }
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                closeCode.set(code)
                webSocket.close(code, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                closeCode.set(code)
                finishConnection()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                finishConnection()
            }

            private fun finishConnection() {
                if (finished.getAndSet(true)) return
                done.countDown()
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

        // A successful enqueue isn't delivery. If the stream is still healthy, ask it to
        // acknowledge all preceding frames before falling back to a fresh upload connection.
        if (RecordingState.snapshot.value.phase == RecordingPhase.SAVING && socketReady && !finished.get()) {
            drainRingToSocket(ws)
            if (!ring.hasUnsent && ws.send(RecordingProtocol.SYNC)) {
                if (done.await(3, TimeUnit.SECONDS)) acknowledged.get()?.let { ring.markServerResume(it) }
            }
        }

        finished.set(true)
        socketReady = false
        activeSocket = null
        ws.cancel()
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
            if (RecordingState.snapshot.value.microphoneFailed) {
                if (!startMicrophoneCapture()) {
                    paused = true
                    RecordingState.update { it.microphoneStopped() }
                    refreshNotification()
                    return
                }
            }
            interrupted = false
            requestAudioFocus()
        }
        RecordingState.update {
            it.copy(
                phase = if (next) RecordingPhase.PAUSED else RecordingPhase.RECORDING,
                interrupted = if (!next) false else it.interrupted,
                problem = if (it.microphoneFailed) null else it.problem,
                microphoneFailed = false,
            )
        }
        refreshNotification()
        sendPauseState()
    }

    private fun sendPauseState() {
        val next = paused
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

    private fun beginStop() {
        if (!stopping.compareAndSet(false, true)) return
        paused = true
        RecordingState.update { it.copy(phase = RecordingPhase.SAVING, problem = null) }
        running.set(false)
        refreshNotification()
        synchronized(dataLock) { dataLock.notifyAll() }
        synchronized(reconnectLock) { reconnectLock.notifyAll() }

        Thread({
            try {
                stopMicrophoneCapture()
                // Wait for session creation and the old writer to exit. Never race replay with it.
                streamThread?.join()
                val origin = originUrl
                val token = authToken
                val id = sessionId
                if (origin != null && token != null && id != null) {
                    save(PendingRecording(origin, id, ring), token, acceptPartial = false)
                } else {
                    RecordingState.update {
                        it.copy(
                            phase = RecordingPhase.ERROR,
                            needsReconnect = needsReconnect,
                            problem = if (needsReconnect) "Reconnect this phone to allow recording."
                            else "Couldn’t start the recording session. Check your connection and try again.",
                        )
                    }
                }
            } finally {
                teardownResources()
                stopping.set(false)
                stopSelf()
            }
        }, "hotsauce-stop").start()
    }

    private fun retrySave() {
        val snap = RecordingState.snapshot.value
        val pending = snap.pendingSave
        if (snap.phase != RecordingPhase.ERROR || pending == null || !stopping.compareAndSet(false, true)) return
        val token = TokenVault(this).token
        if (token == null || ServerStore(this).origin != pending.origin) {
            RecordingState.update { it.copy(problem = "Reconnect to the original workspace to retry this save.") }
            stopping.set(false)
            stopSelf()
            return
        }
        val acceptPartial = pending.needsPartialConsent
        RecordingState.update { it.copy(phase = RecordingPhase.SAVING, problem = null) }
        Thread({
            try {
                save(pending, token, acceptPartial)
            } finally {
                stopping.set(false)
                stopSelf()
            }
        }, "hotsauce-retry-save").start()
    }

    private fun save(pending: PendingRecording, token: String, acceptPartial: Boolean) {
        val saved = runCatching {
            pending.save(
                acceptPartial,
                upload = { replay(pending, token) },
                finalizeSession = { stopSessionOnServer(pending.origin, token, pending.id) },
            )
        }.getOrNull()
        RecordingState.update {
            if (saved != null) {
                it.copy(
                    phase = RecordingPhase.SAVED,
                    savedSpace = saved.first,
                    savedPath = saved.second,
                    pendingSave = null,
                    problem = if (pending.needsPartialConsent) "Saved the available audio. Part of the recording is missing." else null,
                )
            } else {
                it.copy(
                    phase = RecordingPhase.ERROR,
                    sessionId = pending.id,
                    pendingSave = pending,
                    problem = when {
                        pending.ring.hasUnconfirmed -> "Audio is still on this phone. Keep the app open and retry when connected."
                        pending.needsPartialConsent && !acceptPartial -> "The outage lasted longer than the five-minute buffer. Part of the recording is missing."
                        else -> "Couldn’t confirm the save. Tap Retry save when connected."
                    },
                )
            }
        }
    }

    /** Only the saving thread updates the buffer. A late callback cannot rewind a later retry. */
    private fun replay(pending: PendingRecording, token: String) {
        val ready = CountDownLatch(1)
        val synced = CountDownLatch(1)
        val resumeFrom = AtomicReference<Long?>(null)
        val acknowledged = AtomicReference<Long?>(null)
        val request = Request.Builder().url(RecordingProtocol.wsUrl(pending.origin, pending.id)).build()
        val ws = wsClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(RecordingProtocol.encodeAuth(token))
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                when (val event = RecordingProtocol.decodeServerMessage(text)) {
                    is RecordingProtocol.ServerEvent.Ready -> {
                        resumeFrom.set(event.resumeFromMe)
                        ready.countDown()
                    }
                    is RecordingProtocol.ServerEvent.Synced -> {
                        acknowledged.set(event.resumeFromMe)
                        synced.countDown()
                    }
                    else -> Unit
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, null)
                releaseWaiters()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = releaseWaiters()

            private fun releaseWaiters() {
                ready.countDown()
                synced.countDown()
            }
        })
        try {
            if (!ready.await(10, TimeUnit.SECONDS)) return
            val buffer = pending.ring
            val from = buffer.markServerResume(resumeFrom.get() ?: return)
            if (!buffer.hasUnconfirmed) return
            for (slice in buffer.read(from)) {
                val frame = RecordingProtocol.encodeAudioFrame(slice.bytes)
                if (!ws.send(frame.toByteString(0, frame.size))) return
                buffer.markSent(slice.offset + slice.bytes.size)
            }
            if (!ws.send(RecordingProtocol.SYNC) || !synced.await(18, TimeUnit.SECONDS)) return
            buffer.markServerResume(acknowledged.get() ?: return)
        } finally {
            ws.cancel()
        }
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
            check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING)
            captureThread = Thread({
                val buf = ByteArray(CHUNK_BYTES)
                while (running.get()) {
                    val read = readMicrophone({ record.read(buf, 0, buf.size) }) {
                        main.post { microphoneStopped(record) }
                    }
                    if (read < 0) break
                    if (read > 0 && !paused && !interrupted) {
                        val slice = if (read == buf.size) buf else buf.copyOf(read)
                        ring.append(slice)
                        synchronized(dataLock) { dataLock.notifyAll() }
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

    /** A failed read (including ERROR_DEAD_OBJECT) cannot be repaired by toggling a flag. */
    private fun microphoneStopped(record: AudioRecord) {
        if (!running.get() || stopping.get() || audioRecord !== record) return
        paused = true
        stopMicrophoneCapture()
        RecordingState.update { it.microphoneStopped() }
        refreshNotification()
        sendPauseState()
    }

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
            if (res.code == 401 || res.code == 403) needsReconnect = true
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
        RecordingState.update {
            it.copy(phase = RecordingPhase.ERROR, problem = message, needsReconnect = needsReconnect)
        }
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
                microphoneFailed = snap.microphoneFailed,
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
        microphoneFailed: Boolean = false,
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
            microphoneFailed -> "Microphone stopped. Tap Resume to retry."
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
                .callTimeout(60, TimeUnit.SECONDS)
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
