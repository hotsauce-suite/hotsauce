package work.hotsauce.app.recording

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import work.hotsauce.app.HotsauceTheme
import work.hotsauce.app.LauncherActivity
import work.hotsauce.app.ServerStore
import work.hotsauce.app.TokenVault
import java.net.URLEncoder

/**
 * Native screen-off recorder for Android (both one-tap voice notes and in-person meetings).
 * Delegates microphone capture and streaming to [RecordingService], so locking the screen or
 * switching apps never interrupts the recording.
 */
class RecorderActivity : ComponentActivity() {
    private var pendingMode: String? = null
    private var pendingTitle: String? = null
    private var pendingEventId: String? = null
    private var launchVersion by mutableStateOf(0)
    private var requestedMode by mutableStateOf(RecordingMode.VOICE_NOTE)
    private var requestedTitle by mutableStateOf("")
    private var requestedEventId: String? = null

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            val micGranted = results[Manifest.permission.RECORD_AUDIO] == true || hasMicPermission()
            val mode = pendingMode?.let(RecordingMode::parse)
            val title = pendingTitle.orEmpty()
            val eventId = pendingEventId
            pendingMode = null
            pendingTitle = null
            pendingEventId = null
            if (micGranted && mode != null) {
                launchRecordingService(mode, title, eventId)
            } else if (!micGranted) {
                RecordingState.update {
                    it.copy(
                        phase = RecordingPhase.ERROR,
                        problem = "Microphone permission is required to record. Enable it in Android Settings → Apps → Hotsauce.",
                    )
                }
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        if (savedInstanceState != null) {
            pendingMode = savedInstanceState.getString(STATE_PENDING_MODE)
            pendingTitle = savedInstanceState.getString(STATE_PENDING_TITLE)
            pendingEventId = savedInstanceState.getString(STATE_PENDING_EVENT_ID)
        }

        applyIntent(intent, allowAutoStart = savedInstanceState == null)

        setContent {
            HotsauceTheme {
                val snap by RecordingState.snapshot.collectAsState()
                val origin = ServerStore(this).origin
                val connected = TokenVault(this).token != null
                RecorderScreen(
                    snapshot = snap,
                    connected = origin != null && connected,
                    launchVersion = launchVersion,
                    initialMode = requestedMode,
                    initialTitle = requestedTitle,
                    onConnect = {
                        startActivity(
                            Intent(this, LauncherActivity::class.java)
                                .putExtra(LauncherActivity.EXTRA_CONNECT, true),
                        )
                        finish()
                    },
                    onStart = { mode, title ->
                        startWithPermissions(mode, title, requestedEventId)
                    },
                    onTogglePause = { sendServiceAction(RecordingService.ACTION_TOGGLE_PAUSE) },
                    onStop = { sendServiceAction(RecordingService.ACTION_STOP) },
                    onRetrySave = { sendServiceAction(RecordingService.ACTION_RETRY_SAVE) },
                    onReset = { RecordingState.reset() },
                    onOpenSaved = { space, path ->
                        val encoded = path.split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
                        val target = "/meetings/${URLEncoder.encode(space, "UTF-8")}/$encoded"
                        RecordingState.reset()
                        startActivity(
                            Intent(this, LauncherActivity::class.java)
                                .putExtra(LauncherActivity.EXTRA_PATH, target),
                        )
                        finish()
                    },
                    onClose = { finish() },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyIntent(intent, allowAutoStart = true)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_PENDING_MODE, pendingMode)
        outState.putString(STATE_PENDING_TITLE, pendingTitle)
        outState.putString(STATE_PENDING_EVENT_ID, pendingEventId)
    }

    private fun applyIntent(intent: Intent?, allowAutoStart: Boolean) {
        val mode = resolveMode(intent)
        val title = resolveTitle(intent)
        val eventId = resolveEventId(intent)
        requestedMode = mode
        requestedTitle = title
        requestedEventId = eventId
        launchVersion += 1

        // Only internal unexported launches (widgets / shortcuts via LauncherActivity) may auto-start.
        // External hotsauce://record links arrive through RecordLinkActivity and always require a tap.
        val isTrustedInternalLaunch = componentName.className == RecorderActivity::class.java.name
        val autoStart = allowAutoStart &&
            isTrustedInternalLaunch &&
            intent?.getBooleanExtra(EXTRA_AUTO_START, false) == true

        val origin = ServerStore(this).origin
        val connected = TokenVault(this).token != null
        val snap = RecordingState.snapshot.value
        if (autoStart && connected && origin != null && mode == RecordingMode.VOICE_NOTE &&
            (snap.phase == RecordingPhase.IDLE || snap.phase == RecordingPhase.SAVED || snap.phase == RecordingPhase.ENDED_ELSEWHERE)
        ) {
            if (snap.phase != RecordingPhase.IDLE) RecordingState.reset()
            startWithPermissions(RecordingMode.VOICE_NOTE, "", null)
        }
    }

    private fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun startWithPermissions(mode: RecordingMode, title: String, eventId: String?) {
        val needed = ArrayList<String>()
        if (!hasMicPermission()) needed.add(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isEmpty()) {
            launchRecordingService(mode, title, eventId)
        } else {
            pendingMode = mode.wireValue
            pendingTitle = title
            pendingEventId = eventId
            permissionLauncher.launch(needed.toTypedArray())
        }
    }

    private fun launchRecordingService(mode: RecordingMode, title: String, eventId: String?) {
        val svc = Intent(this, RecordingService::class.java)
            .setAction(RecordingService.ACTION_START)
            .putExtra(RecordingService.EXTRA_MODE, mode.wireValue)
            .putExtra(RecordingService.EXTRA_TITLE, title)
            .putExtra(RecordingService.EXTRA_EVENT_ID, eventId)
        ContextCompat.startForegroundService(this, svc)
    }

    private fun sendServiceAction(action: String) {
        startService(Intent(this, RecordingService::class.java).setAction(action))
    }

    private fun resolveMode(intent: Intent?): RecordingMode {
        val raw = intent?.getStringExtra(EXTRA_MODE) ?: intent?.data?.getQueryParameter("mode")
        return RecordingMode.parse(raw)
    }

    private fun resolveTitle(intent: Intent?): String =
        (intent?.getStringExtra(EXTRA_TITLE) ?: intent?.data?.getQueryParameter("title")).orEmpty().take(200)

    private fun resolveEventId(intent: Intent?): String? =
        (intent?.getStringExtra(EXTRA_EVENT_ID) ?: intent?.data?.getQueryParameter("event"))?.takeIf { it.isNotBlank() }

    companion object {
        const val EXTRA_MODE = "mode"
        const val EXTRA_TITLE = "title"
        const val EXTRA_EVENT_ID = "event_id"
        const val EXTRA_AUTO_START = "auto_start"

        private const val STATE_PENDING_MODE = "pending_mode"
        private const val STATE_PENDING_TITLE = "pending_title"
        private const val STATE_PENDING_EVENT_ID = "pending_event_id"
    }
}

@Composable
private fun RecorderScreen(
    snapshot: RecordingSnapshot,
    connected: Boolean,
    launchVersion: Int,
    initialMode: RecordingMode,
    initialTitle: String,
    onConnect: () -> Unit,
    onStart: (RecordingMode, String) -> Unit,
    onTogglePause: () -> Unit,
    onStop: () -> Unit,
    onRetrySave: () -> Unit,
    onReset: () -> Unit,
    onOpenSaved: (String, String) -> Unit,
    onClose: () -> Unit,
) {
    var modeWire by rememberSaveable(launchVersion) { mutableStateOf(initialMode.wireValue) }
    var title by rememberSaveable(launchVersion) { mutableStateOf(initialTitle) }
    var consent by rememberSaveable(launchVersion) { mutableStateOf(false) }
    val mode = RecordingMode.parse(modeWire)

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            Modifier
                .safeDrawingPadding()
                .padding(24.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = when {
                        snapshot.isBusy -> snapshot.title
                        mode == RecordingMode.VOICE_NOTE -> "Voice note"
                        else -> "Record meeting"
                    },
                    style = MaterialTheme.typography.headlineMedium,
                )
                if (!snapshot.isBusy) {
                    OutlinedButton(onClick = onClose) { Text("Done") }
                }
            }

            if (!connected) {
                Text("Connect this Android phone to your Hotsauce workspace to record voice notes and in-person meetings with the screen off.")
                Button(onClick = onConnect, modifier = Modifier.fillMaxWidth()) {
                    Text("Connect Hotsauce")
                }
                return@Column
            }

            when (snapshot.phase) {
                RecordingPhase.IDLE -> {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = mode == RecordingMode.VOICE_NOTE,
                            onClick = { modeWire = RecordingMode.VOICE_NOTE.wireValue },
                            label = { Text("Voice note") },
                        )
                        FilterChip(
                            selected = mode == RecordingMode.MEETING,
                            onClick = { modeWire = RecordingMode.MEETING.wireValue },
                            label = { Text("In-person meeting") },
                        )
                    }
                    if (mode == RecordingMode.MEETING) {
                        OutlinedTextField(
                            value = title,
                            onValueChange = { title = it.take(200) },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            label = { Text("Meeting title") },
                            placeholder = { Text("Team catch-up") },
                        )
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("Everyone agreed to recording", Modifier.weight(1f))
                            Switch(checked = consent, onCheckedChange = { consent = it })
                        }
                    }
                    Text(
                        "Keeps recording when your screen is locked or in another app, with Pause and Stop controls on your lock screen.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    val canStart = mode == RecordingMode.VOICE_NOTE || (consent && title.trim().isNotEmpty())
                    Button(
                        onClick = { onStart(mode, title) },
                        enabled = canStart,
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                    ) {
                        Text(if (mode == RecordingMode.VOICE_NOTE) "Start voice note" else "Start recording")
                    }
                }

                RecordingPhase.STARTING, RecordingPhase.SAVING -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        CircularProgressIndicator()
                        Text(if (snapshot.phase == RecordingPhase.SAVING) "Saving to Hotsauce…" else "Starting microphone…")
                    }
                }

                RecordingPhase.RECORDING, RecordingPhase.PAUSED -> {
                    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
                    LaunchedEffect(snapshot.phase) {
                        while (snapshot.phase == RecordingPhase.RECORDING) {
                            nowMs = System.currentTimeMillis()
                            delay(500)
                        }
                    }
                    val elapsedSec = maxOf(0L, (nowMs - snapshot.startedAtMs) / 1000L)
                    val mins = elapsedSec / 60L
                    val secs = elapsedSec % 60L

                    Card(
                        Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = when {
                                    snapshot.microphoneFailed -> "Microphone stopped"
                                    snapshot.interrupted -> "Paused during phone call"
                                    snapshot.phase == RecordingPhase.PAUSED -> "Paused"
                                    else -> "Recording"
                                },
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                            )
                            Text(
                                text = "%d:%02d".format(mins, secs),
                                style = MaterialTheme.typography.displayMedium.copy(fontFamily = FontFamily.Monospace),
                            )
                            Text(
                                if (snapshot.microphoneFailed) "No audio is being recorded."
                                else "You can lock your screen — Hotsauce keeps recording in the background, with Pause and Stop on your lock screen.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                            )
                        }
                    }

                    if (!snapshot.online) {
                        Text(
                            "Offline — buffering up to 5 minutes of audio on this phone until reconnected.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }

                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedButton(
                            onClick = onTogglePause,
                            modifier = Modifier.weight(1f).height(52.dp),
                        ) {
                            Text(if (snapshot.phase == RecordingPhase.PAUSED) "Resume" else "Pause")
                        }
                        Button(
                            onClick = onStop,
                            modifier = Modifier.weight(1f).height(52.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                        ) {
                            Text("Stop & save")
                        }
                    }
                }

                RecordingPhase.SAVED -> {
                    Text(
                        if (snapshot.mode == RecordingMode.VOICE_NOTE) "Voice note saved." else "Meeting saved.",
                        style = MaterialTheme.typography.titleMedium,
                    )
                    val space = snapshot.savedSpace
                    val path = snapshot.savedPath
                    if (space != null && path != null) {
                        Button(
                            onClick = { onOpenSaved(space, path) },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Open in Hotsauce")
                        }
                    }
                    OutlinedButton(onClick = onReset, modifier = Modifier.fillMaxWidth()) {
                        Text("Record another")
                    }
                }

                RecordingPhase.ENDED_ELSEWHERE -> {
                    Text("Recording ended.", style = MaterialTheme.typography.titleMedium)
                    OutlinedButton(onClick = onReset, modifier = Modifier.fillMaxWidth()) {
                        Text("Record another")
                    }
                }

                RecordingPhase.ERROR -> {
                    snapshot.problem?.let {
                        Text(it, color = MaterialTheme.colorScheme.error)
                    }
                    val pending = snapshot.pendingSave
                    if (pending != null) {
                        Button(onClick = onRetrySave, modifier = Modifier.fillMaxWidth()) {
                            Text(if (pending.needsPartialConsent) "Save available audio" else "Retry save")
                        }
                        var discard by remember { mutableStateOf(false) }
                        OutlinedButton(onClick = { discard = true }, modifier = Modifier.fillMaxWidth()) {
                            Text("Discard unsaved audio")
                        }
                        if (discard) {
                            AlertDialog(
                                onDismissRequest = { discard = false },
                                title = { Text("Discard this phone’s unsaved audio?") },
                                confirmButton = { Button(onClick = onReset) { Text("Discard") } },
                                dismissButton = { OutlinedButton(onClick = { discard = false }) { Text("Cancel") } },
                            )
                        }
                    } else {
                        if (snapshot.needsReconnect) {
                            Button(onClick = { onReset(); onConnect() }, modifier = Modifier.fillMaxWidth()) {
                                Text("Reconnect to allow recording")
                            }
                        }
                        OutlinedButton(onClick = onReset, modifier = Modifier.fillMaxWidth()) {
                            Text("Start over")
                        }
                    }
                }
            }

            if (snapshot.problem != null && snapshot.phase != RecordingPhase.ERROR) {
                Text(
                    snapshot.problem,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (snapshot.transcript.isNotEmpty() || snapshot.partial.isNotEmpty()) {
                Spacer(Modifier.height(4.dp))
                Text("Live transcript", style = MaterialTheme.typography.titleSmall)
                Card(Modifier.fillMaxWidth()) {
                    val combined = buildString {
                        append(snapshot.transcript)
                        if (snapshot.partial.isNotEmpty()) {
                            if (isNotEmpty()) append("\n")
                            append(snapshot.partial)
                        }
                    }
                    Text(combined, Modifier.padding(14.dp), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}
