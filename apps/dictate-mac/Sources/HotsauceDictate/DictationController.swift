import AppKit
import DictateCore
import os

/// One dictation at a time: the hotkey starts and stops the recorder, the audio goes to Hotsauce,
/// the text goes where the cursor was. Main thread only.
@MainActor
final class DictationController {
    enum Status: Equatable {
        case idle
        case recording
        case paused
        case processing
        case error(String)
    }

    /// The server's limit is 15 MB; 7.5 minutes of 16 kHz PCM16 is 14.4 MB.
    static let maxSeconds: TimeInterval = 450
    /// A hands-free dictation this short is a slip, not speech.
    static let minSeconds: TimeInterval = 0.3

    private let settings: Settings
    private let recorder = Recorder()
    private let overlay = Overlay()
    /// The glow around the window being dictated into ("Edge glow while dictating").
    private let glow = EdgeGlow()
    private var machine = HotkeyStateMachine() { didSet { publishArmed() } }
    private var target: NSRunningApplication?
    private var maxTimer: Timer?
    private var remainingMaxSeconds: TimeInterval = DictationController.maxSeconds
    private var segmentStartedAt: TimeInterval = 0
    private var inFlight: Task<Void, Never>?
    /// Each dictation's words go in once, whichever path writes them up (docs/PLAN-dictate-paste-once.md, R1).
    private var pasteOnce = PasteOnce()
    /// The member's sounds (docs/PLAN-dictate-send-and-sounds.md, R11).
    private let sounds = DictateSoundPlayer()
    /// This dictation ends with Return after its paste: the send key, or ⇧ as it finished (R9, R10).
    private var sendAfterPaste = false
    /// Watching the first seconds for a mic that hears nothing (R13).
    private var silence: SilenceWatch?
    /// Plays the start sound once a press has lasted long enough to be a dictation, not a tap.
    private var announceTimer: Timer?
    /// The start sound played, so stopping or cancelling has a sound too.
    private var announced = false { didSet { publishArmed() } }
    private var resuming = false { didSet { publishArmed() } }
    /// Counts recordings, so a delayed step can tell it still belongs to the one that asked.
    private var take = 0
    /// Says the connection is slow while the words are on their way (R13).
    private var slowTimer: Timer?
    /// Set between the send key and the send, while the mic catches the last word.
    private var finishingSend: Timer?
    /// Whether real sound has come from the mic yet, so the start sound means it's listening
    /// (docs/PLAN-dictate-polish.md, R9).
    private var firstSound = FirstSound()
    /// When this recording started, on the monotonic uptime clock.
    private var startedAt: TimeInterval = 0
    /// Monotonic uptime when the first PCM buffer arrived (may still be silence).
    private var firstBufferAt: TimeInterval?
    /// Monotonic uptime when the first usable non-zero audio arrived.
    private var firstUsableAt: TimeInterval?
    /// The loudest this recording has been, to tell a dictation that heard nothing (R11).
    private var quiet = QuietRecording()
    /// Visible fallback notice if a pinned mic was disconnected (open lid -> built-in mic).
    private var fallbackHint: String?
    /// Name of the resolved microphone for this take.
    private var activeMicName = "Microphone"
    /// Whether "Connecting microphone…" has been shown for this take.
    private var connectingShown = false

    private(set) var status: Status = .idle { didSet { onChange() } }
    /// The last dictation that failed in a way a retry could fix, with where it was going.
    struct Pending {
        let request: DictationRequest
        let target: NSRunningApplication?
        let samples: [Int16]
        let around: Task<TextAround.Around?, Never>
        let connection: ConnectionStore.Connection
    }
    private(set) var failed: Pending?
    private var pending: Pending?
    private var recordingConnection: ConnectionStore.Connection?
    /// Where this dictation is written up (docs/PLAN-offline.md, step A2).
    private var route: SpeechRoute = .server
    /// When the server last couldn't be reached; the device is used for a minute after.
    private var serverFailedAt: Date?
    /// This dictation stays on the Mac because the member chose "On this Mac only"
    /// (docs/PLAN-dictate-models.md, R8): written up here, and only its text sent to be tidied.
    private var keptOnMac = false
    /// With `keptOnMac`: whether the text is sent to be tidied (not with Cleanup off).
    private var tidyOnMac = true
    var onChange: () -> Void = {}
    /// Just before the microphone starts, so the page's music is already held (music M10).
    var willRecord: () -> Void = {}
    /// Each step of a dictation, for Settings → This Mac → Test dictation key
    /// (docs/PLAN-fast-shortcut.md, R7). Numbers and the mic's name only.
    var onTest: (DictationTestEvent) -> Void = { _ in }
    /// When the key that started this recording went down (system uptime, as key events carry it).
    private var pressedAt: TimeInterval?
    /// The slow-mic tip shows once per run (R5).
    private var toldSlowMic = false

    init(settings: Settings, history: HistoryStore) {
        self.settings = settings
        self.history = history
        _ = NetworkWatch.shared // starts watching now, so the first key press has an answer
        recorder.preferredInput = { [settings] in settings.microphoneUID }
        recorder.priorityInputs = { [settings] in settings.microphonePriority }
        recorder.onLevel = { [weak self] level in
            guard let self else { return }
            self.overlay.model.push(level: level)
            self.glow.push(level: level)
            self.firstSound.push(level: level)
            self.quiet.push(level: level)
            if self.firstSound.heard, !self.announced {
                self.checkAnnounceReady()
            }
            if var watch = self.silence {
                let silent = watch.push(level: level, at: ProcessInfo.processInfo.systemUptime)
                self.silence = watch
                if silent { self.overlay.showHint("No sound from the mic") }
            }
        }
        recorder.onFirstBuffer = { [weak self] _ in
            guard let self, self.firstBufferAt == nil else { return }
            self.firstBufferAt = ProcessInfo.processInfo.systemUptime
        }
        recorder.onFirstUsableAudio = { [weak self] mic in
            guard let self else { return }
            if self.resuming { self.confirmResume() }
            guard self.firstUsableAt == nil else { return }
            let now = ProcessInfo.processInfo.systemUptime
            self.firstUsableAt = now
            guard let pressedAt = self.pressedAt else { return }
            let ms = max(0, Int((now - pressedAt) * 1000))
            self.onTest(.listening(mic: mic, ms: ms))
            if SlowMic.isSlow(ms: ms), !self.toldSlowMic {
                self.toldSlowMic = true
                self.overlay.showHint(SlowMic.tip)
            }
        }
        recorder.onNoAudio = { [weak self] kind in
            let message = kind == .digitalSilence
                ? "Microphone is muted or silent"
                : "No audio from the microphone"
            if let self, self.resuming {
                self.machine.restorePaused()
                self.pauseRecording()
            }
            self?.overlay.showHint(message)
            self?.onTest(.failed(message))
        }
        // A webcam's mic that sleeps until its camera is on (docs/PLAN-webcam-mic-wake.md).
        recorder.onWakingCamera = { [weak self] in
            self?.overlay.showHint(WebcamMic.wakingHint)
        }
        recorder.onCameraBlocked = { [weak self] in
            self?.overlay.showHint(WebcamMic.blockedHint)
            self?.onTest(.failed(WebcamMic.blockedHint))
        }
        refreshChoices()
        watchFrontApp()
        overlay.onCycleMode = { [weak self] in self?.cycleOverlayMode() }
        overlay.onTogglePause = { [weak self] in self?.togglePauseFromOverlay() }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshChoices() }
        }
    }

    /// One-off mode override from menu bar, floating pill badge, or Write it out key
    /// (docs/PLAN-dictate-mode-shortcut.md). Reverts to `settings.mode` after one dictation.
    private var modeOverride = ModeOverride()
    /// True when the pending keyDown came from `settings.writeOutHotkey`.
    private var pendingWriteOutKey = false
    /// Which modifier key started the active recording (so `rightShift` as Write it out key
    /// doesn't self-trigger Shift-to-Send).
    private var activeHotkey: Hotkey?

    var effectiveMode: DictationMode { modeOverride.effective(defaultMode: settings.mode) }
    var oneOffMode: DictationMode? { modeOverride.next }
    var activeOverrideMode: DictationMode? {
        guard let active = modeOverride.active, active != settings.mode else { return nil }
        return active
    }

    /// Highlighted text captured via Accessibility at key-down (docs/PLAN-dictate-selected-text.md).
    private var activeSelectedText: String?
    private var aroundResolved = false
    /// At most one background Accessibility read per live phrase. Only advance the tracker
    /// after a verified insertion. The next cumulative partial or the final tail catches up.
    private var liveCheck: Task<Void, Never>?

    private var cleanupReachableForSelection: Bool {
        tidyOnMac && (route == .server || (keptOnMac && NetworkWatch.shared.isUp))
    }

    private func activeSelectedText(for mode: DictationMode) -> String? {
        guard SelectedText.isEnabled(mode: mode, cleanupEnabled: cleanupReachableForSelection) else { return nil }
        return activeSelectedText
    }

    func setOneOffMode(_ mode: DictationMode) {
        if recorder.isActive && liveTracker.typedAny {
            overlay.showHint("Already live-typing")
            return
        }
        modeOverride.setOneOff(mode, defaultMode: settings.mode)
        if recorder.isActive {
            clearDirectSpeculation()
            let hasSelection = activeSelectedText(for: effectiveMode) != nil
            // Only downgrade Live Typing to preview before any words are typed; never upgrade
            // preview to live typing mid-recording because liveAround wasn't captured up front.
            if activeLiveMode == .type && (hasSelection || settings.liveText.effective(for: effectiveMode) != .type) {
                activeLiveMode = .preview
            }
            overlay.setMode(effectiveMode, isOverride: modeOverride.isOverriding(defaultMode: settings.mode))
            overlay.setHasSelectedText(hasSelection)
        }
        onChange()
    }

    func clearOneOffMode() {
        modeOverride.clearOneOff()
        onChange()
    }

    private func cycleOverlayMode() {
        guard recorder.isActive else { return }
        if liveTracker.typedAny {
            overlay.showHint("Already live-typing")
            return
        }
        let next = modeOverride.cycleActive(defaultMode: settings.mode)
        clearDirectSpeculation()
        let hasSelection = activeSelectedText(for: next) != nil
        if activeLiveMode == .type && (hasSelection || settings.liveText.effective(for: next) != .type) {
            activeLiveMode = .preview
        }
        overlay.setMode(next, isOverride: modeOverride.isOverriding(defaultMode: settings.mode))
        overlay.setHasSelectedText(hasSelection)
    }

    private func togglePauseFromOverlay() {
        let action = machine.togglePause()
        perform(action)
    }

    /// When `refreshChoices()` last started a network sync, to avoid hammering the server on rapid dictations.
    private var lastChoicesRefreshAt: Date?
    /// When `api.deepgram.com` TLS was last prewarmed.
    private var lastDeepgramPrewarmAt: Date?
    /// Cursor context read at key-down so paste doesn't wait on AX IPC after fast direct/local ASR.
    private var keyDownAroundTask: Task<TextAround.Around?, Never>?
    /// Speculative `client.clean` fired after a 300 ms pause during direct Deepgram streaming.
    private var directSpeculationTimer: Timer?
    private var directSpeculation: (transcript: String, mode: DictationMode, selectedText: String?, task: Task<DictationResult?, Never>)?
    /// This recording's early cleanups: at most four, one at a time, clean mode only.
    private var speculationPolicy = SpeculationPolicy()
    /// Asks again with the newest words when a pause came while an early cleanup was in flight.
    private var speculateAgain: (@MainActor () -> Void)?
    /// Sent with each of this recording's cleanups, early or final, so it counts once in Year in review.
    private var takeDictationId = UUID().uuidString

    private func clearDirectSpeculation() {
        directSpeculationTimer?.invalidate()
        directSpeculationTimer = nil
        directSpeculation?.task.cancel()
        directSpeculation = nil
    }

    private func scheduleDirectSpeculation(
        take: Int,
        committed: String,
        server: URL,
        token: String,
        mode: DictationMode,
        appName: String?,
        appBundle: String?
    ) {
        // Selection consent must be checked at finish, never from a speculative request.
        guard self.take == take, recorder.isRecording, tidyOnMac, mode == .clean,
              aroundResolved, liveAround?.hasSelection != true else { return }
        let trimmed = committed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if mode == .clean, LocalCleanup.skipsCleanup(trimmed, language: nil, engine: .model) {
            clearDirectSpeculation()
            return
        }
        if directSpeculation?.transcript == trimmed,
           directSpeculation?.mode == mode,
           directSpeculation?.selectedText == nil { return }
        // A newer pause restarts the wait but never cancels a cleanup already on its way.
        directSpeculationTimer?.invalidate()
        speculateAgain = { [weak self] in
            self?.scheduleDirectSpeculation(
                take: take, committed: committed, server: server, token: token,
                mode: self?.effectiveMode ?? mode, appName: appName, appBundle: appBundle
            )
        }
        directSpeculationTimer = Timer.scheduledTimer(withTimeInterval: 0.3, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.take == take, self.recorder.isRecording else { return }
                let currentMode = self.effectiveMode
                guard self.aroundResolved, self.liveAround?.hasSelection != true,
                      self.speculationPolicy.shouldFire(trimmed, mode: currentMode) else { return }
                let client = DictationClient(server: server, token: token)
                let dummy = DictationRequest(
                    audio: Data(),
                    mode: currentMode,
                    appName: appName,
                    appBundle: appBundle,
                    selectedText: nil,
                    dictationId: self.takeDictationId
                )
                let task = Task<DictationResult?, Never> { @MainActor [weak self] in
                    let result = try? await client.clean(trimmed, like: dummy, engine: .model)
                    if let self, self.take == take, self.speculationPolicy.settled() { self.speculateAgain?() }
                    return result
                }
                self.directSpeculation = (transcript: trimmed, mode: currentMode, selectedText: nil, task: task)
            }
        }
    }

    private func checkAnnounceReady() {
        guard recorder.isRecording, !announced, !resuming else { return }
        let held = ProcessInfo.processInfo.systemUptime - startedAt
        if firstSound.ready(heldFor: held, minimumHold: 0) { showPill() }
        guard firstSound.ready(heldFor: held, minimumHold: machine.minimumHold) else { return }
        announceTimer?.invalidate()
        announceTimer = nil
        announce()
    }

    /// Asks the server for the member's Dictate choices and remembers them for the next key
    /// press. A failure keeps the last known ones. `newConnection` forgets the old ones first:
    /// they were another account's, and until these are known a dictation stays on the Mac.
    func refreshChoices(newConnection: Bool = false) {
        if newConnection {
            // Invalidate queued AX reads, delayed sends and callbacks from the old account.
            take += 1
            machine.reset()
            finishingSend?.invalidate()
            finishingSend = nil
            cancelRecording(consumed: true)
            inFlight?.cancel()
            inFlight = nil
            pending = nil
            failed = nil
            recordingConnection = nil
            sendAfterPaste = false
            slowTimer?.invalidate()
            clearDirectSpeculation()
            serverFailedAt = nil
            overlay.hide()
            glow.finish()
            status = .idle
            onHistoryChange()
            SpeechPreference.forget()
            WordFixes.forget()
            Snippets.forget()
            SmartSpacing.forget()
            directGrant = nil
            lastChoicesRefreshAt = nil
        }
        guard let connection = ConnectionStore.connection() else { return }
        if !newConnection,
           let last = lastChoicesRefreshAt,
           Date().timeIntervalSince(last) < 30,
           (SpeechPreference.known()?.keepOnMac == true || directGrant?.isUsable(leeway: 120) == true) {
            return
        }
        lastChoicesRefreshAt = Date()
        let client = DictationClient(server: connection.server, token: connection.token)
        Task { @MainActor [weak self] in
            var keepsOnMac = SpeechPreference.known()?.keepOnMac ?? true
            if let choices = try? await client.choices() {
                guard ConnectionStore.connection()?.token == connection.token else { return }
                SpeechPreference.set(choices.known)
                DictatePrefs.remember(sendKey: choices.sendKey, sounds: choices.sounds)
                keepsOnMac = choices.keepsSpeechOnMac
            }
            if keepsOnMac {
                self?.directGrant = nil
            } else if self?.directGrant?.isUsable(leeway: 120) != true {
                if let grant = try? await client.directToken(),
                   ConnectionStore.connection()?.token == connection.token {
                    self?.directGrant = grant
                }
            }
            // Kept for dictations written up without the server (H6) and voice snippets (R4).
            if let words = try? await client.words() {
                guard ConnectionStore.connection()?.token == connection.token else { return }
                if let fixes = words.fixes { WordFixes.save(fixes) }
                if let snippetList = words.snippetList { Snippets.save(snippetList) }
                // Words that keep their capitals mid-sentence (docs/PLAN-dictate-polish.md, R4).
                SmartSpacing.remember(words: words.mine + words.team)
                // Keep the shown email current if the member changed domain/address.
                if let account = words.account, !account.isEmpty,
                   var current = ConnectionStore.connection(),
                   current.account != account {
                    current.account = account
                    ConnectionStore.setConnection(current)
                }
            }
        }
    }

    /// Tells the key tap what it may swallow, whenever that changes (docs/PLAN-fast-shortcut.md,
    /// R3): Esc while recording, and the send key only once the press has become a dictation (R8).
    /// Before that, Right ⌥+Space and the like are chords and reach the app.
    var onArmedChange: (_ recording: Bool, _ sendReady: Bool) -> Void = { _, _ in }

    private func publishArmed() {
        onArmedChange(machine.isRecording, machine.canSend(announced: announced, resuming: resuming))
    }

    /// The choices for this key press. Not known yet (a new connection the server hasn't
    /// answered for): kept on the Mac, so a voice is never sent before the choice is known.
    private func loadChoices() {
        let known = SpeechPreference.known()
        keptOnMac = known?.keepOnMac ?? true
        tidyOnMac = known?.tidy ?? false
    }

    var isRecording: Bool { machine.isRecording }

    // MARK: Links (docs/PLAN-dictate-polish.md, R14)

    /// The last app in front other than this one: opening a link can bring this app forward, and
    /// the words belong in the app the member was in.
    private var lastOtherApp: NSRunningApplication?

    /// Starts watching which app is in front. Called once.
    private func watchFrontApp() {
        lastOtherApp = Self.otherApp(NSWorkspace.shared.frontmostApplication)
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            MainActor.assumeIsolated {
                if let app = Self.otherApp(app) { self?.lastOtherApp = app }
            }
        }
    }

    private static func otherApp(_ app: NSRunningApplication?) -> NSRunningApplication? {
        guard let app, app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
        return app
    }

    /// The app to dictate into: the one in front, or the one before this app came forward.
    private var frontApp: NSRunningApplication? {
        Self.otherApp(NSWorkspace.shared.frontmostApplication) ?? lastOtherApp
    }

    /// The next start comes from a link.
    private var startedByLink = false
    private var pillShown = false
    private var pillOnDevice = false
    private var pillLabel = ""
    private var lidClosed = false

    /// `hotsauce://dictate/start`, `/stop`, `/toggle`, `/cancel`.
    func handle(link: DictateLink) {
        let action = machine.link(link)
        startedByLink = action == .start
        // Opening the link brought this app forward: give the front back to the member's app.
        if action != .none, NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier {
            lastOtherApp?.activate()
        }
        perform(action, explicitCancel: true)
    }

    /// Dictation history on this Mac (never uploaded); the main window reads it too.
    let history: HistoryStore
    /// Called after a dictation is added, so open windows can update.
    var onHistoryChange: () -> Void = {}

    var lastText: String? { history.records.heard.first?.text }

    var isBusy: Bool { inFlight != nil }

    // MARK: Hotkey

    func handle(_ event: HotkeyMonitor.Event) -> Bool {
        let action: HotkeyAction
        var explicitCancel = false
        switch event {
        case let .keyDown(time, source):
            let endingKey: Hotkey?
            switch source {
            case let .primary(key), let .writeOut(key): endingKey = key
            case .mouse: endingKey = nil
            }
            action = machine.keyDown(at: time, source: source)
            if action == .finish {
                finishRecording(endingKey: endingKey)
                return false
            }
            if action == .start {
                if case .writeOut = source { pendingWriteOutKey = true }
                else { pendingWriteOutKey = false }
                // When main handled it, on the same clock as `onFirstAudio` (event timestamps
                // aren't nanoseconds since boot on every Mac).
                pressedAt = ProcessInfo.processInfo.systemUptime
                onTest(.pressed)
            }
        case let .keyUp(time):
            action = machine.keyUp(at: time)
            if action == .finish { onTest(.released) }
        case .otherKey:
            action = machine.otherKeyDown()
        case .escape:
            action = machine.escape()
            explicitCancel = true
        case .send:
            guard machine.canSend(announced: announced, resuming: resuming) else { return false }
            action = machine.send()
        }
        perform(action, explicitCancel: explicitCancel)
        // Whether Esc or the send key did something; when not, the tap puts the key back.
        if case .escape = event { return action == .cancel }
        if case .send = event { return action == .send }
        return false
    }

    private func perform(_ action: HotkeyAction, explicitCancel: Bool = false) {
        switch action {
        case .none: break
        case .start: startRecording()
        case .finish: finishRecording()
        case .cancel: cancelRecording(consumed: explicitCancel)
        case .send: sendAfterTail()
        case .pause: pauseRecording()
        case .resume: resumeRecording()
        }
    }

    /// The send key: keep listening a moment for the word it was pressed on, then send.
    private func sendAfterTail() {
        guard recorder.isActive, finishingSend == nil else { return }
        if recorder.isPaused {
            finishRecording(send: true, checkShift: false)
            return
        }
        finishingSend = Timer.scheduledTimer(withTimeInterval: SendKey.tailSeconds, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.finishRecording(send: true, checkShift: false) }
        }
    }

    private func startRecording() {
        // Only this start was asked for by a link; a refused one leaves nothing for the next press.
        let byLink = startedByLink
        startedByLink = false
        let usedWriteOutKey = pendingWriteOutKey
        pendingWriteOutKey = false
        // The last one is still catching its final word before it sends.
        guard finishingSend == nil else {
            machine.reset()
            return
        }
        // One at a time: the last one's paste would land in the middle of this one.
        guard inFlight == nil else {
            machine.reset()
            overlay.showMessage("Still writing up the last one…", seconds: 1.5)
            onTest(.failed("Still writing up the last one…"))
            return
        }
        guard let startingConnection = ConnectionStore.connection() else {
            machine.reset()
            overlay.showMessage("Connect this Mac at your workspace’s /dictate page")
            onTest(.failed("Connect this Mac at your workspace’s /dictate page"))
            return
        }
        guard Permissions.microphoneGranted else {
            machine.reset()
            overlay.showMessage("Dictate needs the microphone")
            onTest(.failed("Dictate needs the microphone"))
            Permissions.requestMicrophone { _ in }
            return
        }
        // A key press dictates into whatever is in front, this app's own window included; a link
        // into the app the member was in before the link brought this one forward.
        recordingConnection = startingConnection
        target = byLink ? frontApp : NSWorkspace.shared.frontmostApplication
        loadChoices()
        route = SpeechRouting.choose(networkUp: NetworkWatch.shared.isUp, serverFailedAt: serverFailedAt, now: Date(), keepOnMac: keptOnMac)
        // For the next one: the member may have changed it on the web since.
        refreshChoices()
        take += 1
        let currentTake = take
        let mode = modeOverride.begin(defaultMode: settings.mode, forcedMode: usedWriteOutKey ? .voice : nil)
        activeHotkey = (usedWriteOutKey ? settings.writeOutHotkey : nil) ?? settings.hotkey
        activeLiveMode = settings.liveText.effective(for: mode)
        liveTracker = LiveTypingTracker()
        liveTypedFailed = false
        liveAround = nil
        activeSelectedText = nil
        aroundResolved = false
        liveApple?.stop()
        liveApple = nil
        clearDirectSpeculation()
        speculationPolicy = SpeculationPolicy()
        speculateAgain = nil
        takeDictationId = UUID().uuidString
        keyDownAroundTask?.cancel()
        let startPid = target?.processIdentifier
        let aroundTask = Task { await Inserter.readAround(pid: startPid) }
        keyDownAroundTask = aroundTask
        Task { @MainActor [weak self] in
            let around = await aroundTask.value
            guard let self, self.take == currentTake, self.recorder.isActive else { return }
            self.aroundResolved = true
            self.liveAround = around
            self.activeSelectedText = around?.selected
            let hasSelection = self.activeSelectedText(for: self.effectiveMode) != nil
            if self.activeLiveMode == .type, !self.liveTracker.typedAny,
               around?.hasSelection != false || around?.range?.length != 0 || around?.isEditable != true {
                self.activeLiveMode = .preview
            }
            if hasSelection { self.overlay.setHasSelectedText(true) }
            if around?.incomplete == true { self.overlay.showHint("Select up to 4,000 characters") }
        }
        // Stream while the member speaks; the recording is kept too, for the upload fallback.
        // Offline, nothing is sent anywhere (A2.6).
        if route == .server {
            let connection = startingConnection
            let wantsLive = activeLiveMode != .off
            let onPartial: (@Sendable (String, String) -> Void)?
            if wantsLive {
                onPartial = { [weak self] (committed: String, interim: String) in
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            guard let self else { return }
                            self.handleLivePartial(take: currentTake, committed: committed, interim: interim)
                        }
                    }
                }
            } else {
                onPartial = nil
            }
            if let grant = directGrant, grant.isUsable() {
                let appName = target?.localizedName
                let appBundle = target?.bundleIdentifier
                let onCommitted: @Sendable (String) -> Void = { [weak self] committed in
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            guard let self else { return }
                            self.scheduleDirectSpeculation(
                                take: currentTake,
                                committed: committed,
                                server: connection.server,
                                token: connection.token,
                                mode: self.effectiveMode,
                                appName: appName,
                                appBundle: appBundle
                            )
                        }
                    }
                }
                directStream = DirectDeepgramStream(grant: grant, onPartial: onPartial, onCommitted: onCommitted)
            }
            if directStream == nil {
                stream = DictationStream(
                    server: connection.server,
                    token: connection.token,
                    mode: mode,
                    appName: target?.localizedName,
                    appBundle: target?.bundleIdentifier,
                    live: wantsLive,
                    onPartial: onPartial
                )
            }
        } else if route == .onDevice, activeLiveMode != .off {
            liveApple = LiveAppleSpeech.Holder()
        }
        let stream = stream
        let directStream = directStream
        let apple = liveApple
        recorder.onSamples = { samples in
            directStream?.send(samples)
            stream?.send(samples)
            apple?.append(samples)
        }
        willRecord()
        let isLidClosed = Lid.isClosed
        let startInfo: Recorder.StartInfo
        do {
            startInfo = try recorder.start(lidClosed: isLidClosed)
        } catch {
            directStream?.cancel()
            self.directStream = nil
            clearDirectSpeculation()
            keyDownAroundTask?.cancel()
            keyDownAroundTask = nil
            stream?.cancel()
            self.stream = nil
            liveApple?.stop()
            liveApple = nil
            modeOverride.end(consumed: false)
            activeHotkey = nil
            machine.reset()
            status = .error(error.localizedDescription)
            overlay.showMessage(error.localizedDescription)
            onTest(.failed(error.localizedDescription))
            return
        }
        // Start on-device live captions off the main thread AFTER the mic is already capturing.
        apple?.start { [weak self] (text: String) in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.handleOfflineLivePartial(take: currentTake, text: text)
                }
            }
        }
        status = .recording
        // After the microphone has started, so the glow never delays the recording.
        if settings.edgeGlow { glow.listen(pid: target?.processIdentifier) }
        // Prewarm DNS/TLS for online streaming AND for on-device dictations that may still tidy on the server.
        if route == .server || (keptOnMac && tidyOnMac) { prewarm() }
        startedAt = ProcessInfo.processInfo.systemUptime
        segmentStartedAt = startedAt
        remainingMaxSeconds = Self.maxSeconds
        firstBufferAt = nil
        firstUsableAt = nil
        activeMicName = startInfo.device.name
        fallbackHint = startInfo.fallbackReason
        connectingShown = false
        silence = SilenceWatch(startedAt: startedAt)
        firstSound = FirstSound(heard: false)
        quiet = QuietRecording()
        pillShown = false
        pillOnDevice = route == .onDevice
        pillLabel = keptOnMac ? "On this Mac" : "Offline: on-device"
        lidClosed = QuietRecording.lidWarning(lidClosed: isLidClosed, builtIn: startInfo.device.transport == .builtIn)
        if lidClosed { showPill() }
        announced = false
        announceTimer?.invalidate()
        // Show "Connecting microphone…" truthfully if usable audio hasn't arrived yet, and only
        // play the start sound / show active listening once real sound comes in.
        announceTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { return timer.invalidate() }
                let held = ProcessInfo.processInfo.systemUptime - self.startedAt
                if !self.firstSound.heard, self.firstSound.isConnecting(heldFor: held), !self.connectingShown {
                    self.connectingShown = true
                    self.overlay.showConnecting(
                        onDevice: self.pillOnDevice,
                        label: self.pillLabel,
                        mode: self.effectiveMode,
                        isModeOverride: self.modeOverride.isOverriding(defaultMode: self.settings.mode),
                        isHandsFree: self.machine.isHandsFree,
                        hasSelectedText: self.activeSelectedText(for: self.effectiveMode) != nil
                    )
                    if let fallbackHint = self.fallbackHint { self.overlay.showHint(fallbackHint) }
                    self.onTest(.connecting(mic: self.activeMicName))
                }
                if self.firstSound.ready(heldFor: held, minimumHold: 0) { self.showPill() }
                guard self.firstSound.ready(heldFor: held, minimumHold: self.machine.minimumHold) else { return }
                timer.invalidate()
                self.announce()
            }
        }
        scheduleMaxTimer(seconds: remainingMaxSeconds)
    }

    private func scheduleMaxTimer(seconds: TimeInterval) {
        maxTimer?.invalidate()
        // Timers fire on the main run loop.
        maxTimer = Timer.scheduledTimer(withTimeInterval: max(1, seconds), repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.machine.reset()
                self?.finishRecording(checkShift: false)
            }
        }
    }

    private func pauseRecording() {
        guard recorder.isRecording else { return }
        liveCheck?.cancel()
        liveCheck = nil
        let now = ProcessInfo.processInfo.systemUptime
        remainingMaxSeconds = max(1, remainingMaxSeconds - max(0, now - segmentStartedAt))
        maxTimer?.invalidate()
        maxTimer = nil
        announceTimer?.invalidate()
        announceTimer = nil
        silence = nil
        pressedAt = nil
        announced = false
        resuming = false
        OutputVolume.restore()
        recorder.pause()
        stream?.pause()
        liveApple?.stop()
        liveApple = nil
        pillShown = true
        overlay.showPaused(
            onDevice: pillOnDevice,
            label: pillLabel,
            mode: effectiveMode,
            isModeOverride: modeOverride.isOverriding(defaultMode: settings.mode),
            hasSelectedText: activeSelectedText(for: effectiveMode) != nil
        )
        glow.finish()
        status = .paused
    }

    private func resumeRecording() {
        guard recorder.isPaused else { return }
        resuming = true
        let isLidClosed = Lid.isClosed
        // Resume stream, music hold, and offline live captions BEFORE reopening the mic so the
        // first resumed PCM frames are never dropped on /ws/dictation or missed by liveApple.
        willRecord()
        stream?.resume()
        let resumedApple: LiveAppleSpeech.Holder?
        if route == .onDevice, activeLiveMode != .off {
            let apple = LiveAppleSpeech.Holder()
            liveApple = apple
            resumedApple = apple
            let stream = stream
            let directStream = directStream
            recorder.onSamples = { samples in
                directStream?.send(samples)
                stream?.send(samples)
                apple.append(samples)
            }
        } else {
            resumedApple = nil
        }
        let startInfo: Recorder.StartInfo
        do {
            startInfo = try recorder.resume(lidClosed: isLidClosed)
        } catch {
            stream?.pause()
            if let resumedApple {
                resumedApple.stop()
                liveApple = nil
                let stream = stream
                let directStream = directStream
                recorder.onSamples = { samples in
                    directStream?.send(samples)
                    stream?.send(samples)
                }
            }
            machine.restorePaused()
            resuming = false
            overlay.showHint(error.localizedDescription)
            onChange()
            return
        }
        if let resumedApple {
            let currentTake = take
            resumedApple.start { [weak self] (text: String) in
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        self.handleOfflineLivePartial(take: currentTake, text: text)
                    }
                }
            }
        }
        segmentStartedAt = ProcessInfo.processInfo.systemUptime
        activeMicName = startInfo.device.name
        lidClosed = QuietRecording.lidWarning(lidClosed: isLidClosed, builtIn: startInfo.device.transport == .builtIn)
        fallbackHint = startInfo.fallbackReason
        overlay.showHint("Reconnecting microphone…")
        onTest(.connecting(mic: activeMicName))
    }

    /// Recorder gates this callback on a usable buffer from the new capture generation.
    private func confirmResume() {
        guard machine.isHandsFree, !machine.isPaused, recorder.isRecording else { return }
        resuming = false
        announced = true
        OutputVolume.quiet(settings.quietAudio)
        let now = ProcessInfo.processInfo.systemUptime
        silence = SilenceWatch(startedAt: now)
        scheduleMaxTimer(seconds: remainingMaxSeconds - (now - segmentStartedAt))
        overlay.showResumed()
        onTest(.listening(mic: activeMicName, ms: max(0, Int((now - segmentStartedAt) * 1000))))
        if lidClosed {
            overlay.showHint(QuietRecording.lidMessage)
        } else if let fallbackHint {
            overlay.showHint(fallbackHint)
        }
        if settings.edgeGlow { glow.listen(pid: target?.processIdentifier) }
        status = .recording
    }

    /// The recording pill, once sound really comes in, so a Bluetooth mic still waking up never
    /// looks like it's hearing (R9). A closed lid is said at once (R13).
    private func showPill() {
        guard (!pillShown || overlay.model.connecting), recorder.isRecording else { return }
        pillShown = true
        overlay.showRecording(
            onDevice: pillOnDevice,
            label: pillLabel,
            mode: effectiveMode,
            isModeOverride: modeOverride.isOverriding(defaultMode: settings.mode),
            isHandsFree: machine.isHandsFree,
            hasSelectedText: activeSelectedText(for: effectiveMode) != nil
        )
        if lidClosed {
            overlay.showHint(QuietRecording.lidMessage)
        } else if let fallbackHint {
            overlay.showHint(fallbackHint)
        }
    }

    /// The press has lasted long enough to be a dictation: the start sound, then other apps are
    /// quieted (after the sound, so it is heard), and a check on the connection.
    private func announce() {
        guard recorder.isRecording, !machine.isPaused else { return }
        announced = true
        sounds.play(.start)
        let quiet = settings.quietAudio
        let take = take
        DispatchQueue.main.asyncAfter(deadline: .now() + sounds.length(.start) + 0.05) { [weak self] in
            guard let self, self.recorder.isRecording, !self.machine.isPaused, self.take == take else { return }
            OutputVolume.quiet(quiet)
        }
        let stream = stream
        let sinceStart = ProcessInfo.processInfo.systemUptime - startedAt
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, SlowConnection.streamNotReadyAfter - sinceStart)) { [weak self] in
            guard let self, self.recorder.isRecording, let stream, stream === self.stream, !stream.wasReady else { return }
            self.overlay.showHint("Slow connection")
        }
    }

    /// The end of a recording, whichever way: put other apps' sound back first, so the next
    /// sound is heard at the member's own volume.
    private func endRecording() {
        liveCheck?.cancel()
        liveCheck = nil
        announceTimer?.invalidate()
        announceTimer = nil
        silence = nil
        OutputVolume.restore()
    }

    private func handleLivePartial(take: Int, committed: String, interim: String) {
        guard self.take == take, recorder.isActive else { return }
        if !pillShown, recorder.isRecording, !committed.isEmpty || !interim.isEmpty { showPill() }
        switch activeLiveMode {
        case .off:
            return
        case .preview:
            overlay.showLive(committed: committed, interim: interim)
        case .type:
            // While paused or still waiting on key-down AX selection check, show preview instead
            // of typing so we never overwrite a highlighted selection or drop words on tab switch.
            if recorder.isPaused || resuming || !aroundResolved {
                overlay.showLive(committed: committed, interim: interim)
                return
            }
            if !liveTypedFailed, liveCheck == nil, let start = liveAround, let target {
                var nextTracker = liveTracker
                if let chunk = nextTracker.nextChunk(
                    committed: committed,
                    beforeCursor: liveAround?.before,
                    afterCursor: liveAround?.after,
                    keepWords: SmartSpacing.keptWords(),
                    fixes: WordFixes.cached(),
                    snippets: Snippets.cached()
                ) {
                    let typed = liveTracker.typedText
                    liveCheck = Task { @MainActor [weak self] in
                        let fresh = await Inserter.readAround(pid: target.processIdentifier)
                        guard let self, !Task.isCancelled, self.take == take else { return }
                        self.liveCheck = nil
                        guard self.recorder.isRecording, !self.resuming, self.activeLiveMode == .type else { return }
                        let same = typed.isEmpty ? start.sameTarget(in: fresh) : start.containsInsertion(typed, in: fresh)
                        guard same, Inserter.typeLive(chunk, into: target) else {
                            self.liveTypedFailed = true
                            self.overlay.showLive(committed: committed, interim: interim)
                            return
                        }
                        self.liveTracker = nextTracker
                    }
                }
            }
            if liveTypedFailed {
                overlay.showLive(committed: committed, interim: interim)
            } else {
                overlay.showLive(committed: "", interim: interim)
            }
        }
    }

    private func handleOfflineLivePartial(take: Int, text: String) {
        guard self.take == take, recorder.isRecording, activeLiveMode != .off else { return }
        if !pillShown, !text.isEmpty { showPill() }
        overlay.showLive(committed: "", interim: text)
    }

    private func cancelRecording(consumed: Bool = false) {
        maxTimer?.invalidate()
        maxTimer = nil
        guard recorder.isActive else {
            if consumed { modeOverride.end(consumed: true) }
            activeHotkey = nil
            return
        }
        endRecording()
        resuming = false
        modeOverride.end(consumed: consumed)
        activeHotkey = nil
        if announced { sounds.play(.cancel) }
        announced = false
        recorder.cancel()
        recorder.onSamples = nil
        directStream?.cancel()
        directStream = nil
        clearDirectSpeculation()
        keyDownAroundTask?.cancel()
        keyDownAroundTask = nil
        activeSelectedText = nil
        aroundResolved = false
        stream?.cancel()
        stream = nil
        liveApple?.stop()
        liveApple = nil
        liveTracker = LiveTypingTracker()
        liveTypedFailed = false
        liveAround = nil
        overlay.hide()
        glow.finish()
        status = .idle
    }

    /// `send`: the send key ended it. `checkShift`: ⇧ held as it finished sends it too (R10).
    private func finishRecording(send: Bool = false, checkShift: Bool = true, endingKey: Hotkey? = nil) {
        maxTimer?.invalidate()
        maxTimer = nil
        // The send key was pressed and something else (the time limit) ends it first: still a send.
        let sendPressed = send || finishingSend != nil
        finishingSend?.invalidate()
        finishingSend = nil
        guard recorder.isActive else { return }
        let finalMode = effectiveMode
        activeSelectedText = nil
        aroundResolved = false
        let usedHotkey = activeHotkey ?? settings.hotkey
        activeHotkey = nil
        endRecording()
        let shift = checkShift && shiftSends(shiftHeld: NSEvent.modifierFlags.contains(.shift), hotkey: usedHotkey, endingKey: endingKey, paused: recorder.isPaused || resuming)
        sendAfterPaste = (sendPressed || shift) && !resuming
        resuming = false
        let wasAnnounced = announced
        announced = false
        keyUpUptime = ProcessInfo.processInfo.systemUptime
        let samples = recorder.stop()
        recorder.onSamples = nil
        liveApple?.stop()
        liveApple = nil
        // Blocks still on their way to main count too: a last-moment "yes" is heard (R11).
        quiet.push(level: recorder.loudest)
        let directStream = directStream
        self.directStream = nil
        let stream = stream
        self.stream = nil
        guard Double(samples.count) / 16_000 >= Self.minSeconds else {
            modeOverride.end(consumed: wasAnnounced)
            if wasAnnounced {
                sounds.play(.cancel)
                onTest(.failed(samples.isEmpty ? "No sound came from the microphone" : "Too short: keep holding the key while you speak"))
            }
            sendAfterPaste = false
            directStream?.cancel()
            clearDirectSpeculation()
            keyDownAroundTask?.cancel()
            keyDownAroundTask = nil
            stream?.cancel()
            overlay.hide()
            glow.finish()
            status = .idle
            return
        }
        modeOverride.end(consumed: true)
        // Nothing but the room: sent, the speech service would only guess ("Thank you.") (R11).
        if quiet.heardNothing {
            if wasAnnounced { sounds.play(.cancel) }
            sendAfterPaste = false
            directStream?.cancel()
            clearDirectSpeculation()
            keyDownAroundTask?.cancel()
            keyDownAroundTask = nil
            stream?.cancel()
            glow.finish()
            status = .idle
            overlay.showMessage(QuietRecording.nothingMessage, seconds: 1.5)
            return
        }
        if wasAnnounced { sounds.play(sendAfterPaste ? .send : .stop) }
        // Flush Deepgram immediately on key-up before WAV encoding or Task scheduling so the
        // final tokens start arriving while we prepare the fallback buffer and AX context.
        directStream?.flush()
        let request = DictationRequest(
            audio: WAV.encode(samples: samples),
            mode: finalMode,
            appName: target?.localizedName,
            appBundle: target?.bundleIdentifier,
            selectedText: nil,
            dictationId: takeDictationId
        )
        // Reuse the cursor context already started at key-down (0 ms AX stall after fast ASR).
        let pid = (target ?? NSWorkspace.shared.frontmostApplication)?.processIdentifier
        let aroundTask = keyDownAroundTask ?? Task { await Inserter.readAround(pid: pid) }
        keyDownAroundTask = nil
        self.send(
            request,
            to: target,
            samples: samples,
            stream: stream,
            directStream: directStream,
            route: route,
            aroundTask: aroundTask
        )
    }

    // MARK: Sending

    func retryLast() {
        guard let failed, inFlight == nil, !recorder.isActive else { return }
        guard failed.connection == ConnectionStore.connection() else {
            self.failed = nil
            overlay.showMessage("Connect to the original account to retry")
            return
        }
        recordingConnection = failed.connection
        take += 1
        // A retry uploads the kept recording; the stream that carried it is gone.
        keyUpUptime = nil // a retry's timings aren't measured from the original key-up
        // A retry pastes; it never presses Return in whatever app is in front by then.
        sendAfterPaste = false
        liveTracker = LiveTypingTracker()
        liveTypedFailed = false
        liveAround = nil
        // Retry is for the server: the member pressed it because they're back online. Unless they
        // chose "On this Mac only": then it's written up here again, and the audio never goes.
        loadChoices()
        send(
            failed.request,
            to: failed.target,
            samples: failed.samples,
            route: keptOnMac ? .onDevice : .server,
            aroundTask: failed.around
        )
    }

    private func send(
        _ request: DictationRequest,
        to target: NSRunningApplication?,
        samples: [Int16],
        stream: DictationStream? = nil,
        directStream: DirectDeepgramStream? = nil,
        route: SpeechRoute,
        aroundTask: Task<TextAround.Around?, Never>
    ) {
        let dictation = pasteOnce.begin()
        guard let connection = recordingConnection, connection == ConnectionStore.connection() else {
            stream?.cancel()
            directStream?.cancel()
            glow.finish()
            status = .error("Connection changed")
            overlay.showMessage("Connection changed — dictation cancelled")
            return
        }
        pending = Pending(request: request, target: target, samples: samples, around: aroundTask, connection: connection)
        status = .processing
        overlay.showProcessing()
        glow.think()
        slowTimer?.invalidate()
        if route == .server {
            slowTimer = Timer.scheduledTimer(withTimeInterval: SlowConnection.answerAfter, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated { self?.overlay.showSlow() }
            }
        }
        var client = DictationClient(server: connection.server, token: connection.token)
        let sentUptime = ProcessInfo.processInfo.systemUptime
        inFlight = Task { @MainActor [weak self] in
            let around = await aroundTask.value
            guard !Task.isCancelled, self != nil else { return }
            var request = request
            request.selectedText = nil
            var tidy = self?.tidyOnMac == true
            var useDevice = route == .onDevice
            if around?.hasSelection == true, request.mode != .literal {
                // Check the current preference on every selection (also on Retry). Neither
                // cached consent nor a missing, slow or legacy settings response is enough.
                var choices: DictationClient.Choices?
                if NetworkWatch.shared.isUp {
                    choices = try? await client.choices(forSelection: true)
                }
                guard !Task.isCancelled else { return }
                tidy = SelectedText.permitted(by: choices)
                if choices?.keepsSpeechOnMac == true { useDevice = true }
                if tidy, !useDevice || choices?.keepsSpeechOnMac == true {
                    request.selectedText = around?.selected
                }
            }
            if useDevice {
                stream?.cancel()
                directStream?.cancel()
                self?.clearDirectSpeculation()
                let canTidy = tidy && (self?.keptOnMac == true || route == .server)
                await self?.writeUpOnDevice(samples, request: request, to: target, dictation: dictation, tidy: canTidy)
                return
            }
            do {
                if let directStream {
                    if let outcome = await directStream.finish() {
                        guard !Task.isCancelled else { return }
                        let rawText = outcome.text
                        var finalText = rawText
                        var cleaned = false
                        var llmMs = 0
                        var serverExpanded = false
                        if tidy, request.mode != .literal,
                           !rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            if request.mode == .clean,
                               request.selectedText == nil,
                               LocalCleanup.skipsCleanup(rawText, language: nil, engine: .model) {
                                self?.clearDirectSpeculation()
                                finalText = LocalCleanup.tidyShort(
                                    rawText,
                                    appName: request.appName,
                                    appBundle: request.appBundle,
                                    dictionary: Array(SmartSpacing.keptWords())
                                )
                            } else {
                                var tidied: DictationResult?
                                let trimmedRaw = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
                                self?.directSpeculationTimer?.invalidate()
                                self?.directSpeculationTimer = nil
                                let spec = self?.directSpeculation
                                self?.directSpeculation = nil
                                if let spec,
                                   spec.transcript == trimmedRaw,
                                   spec.mode == request.mode,
                                   spec.selectedText == request.selectedText {
                                    tidied = await spec.task.value
                                } else {
                                    spec?.task.cancel()
                                }
                                if tidied == nil {
                                    do {
                                        tidied = try await client.clean(rawText, like: request, engine: .model)
                                    } catch let error as DictationError where request.selectedText == nil && SpeechRouting.retriesAsCleanUp(after: error, mode: request.mode) {
                                        var cleanUp = request
                                        cleanUp.mode = .clean
                                        tidied = try? await client.clean(rawText, like: cleanUp, engine: .model)
                                    } catch let error as DictationError where error == .notConnected {
                                        self?.directGrant = nil
                                    } catch {}
                                }
                                if let tidied {
                                    finalText = tidied.text
                                    cleaned = tidied.cleaned
                                    llmMs = tidied.ms.llm
                                    serverExpanded = true
                                }
                            }
                        } else {
                            self?.clearDirectSpeculation()
                        }
                        guard !Task.isCancelled else { return }
                        if !serverExpanded {
                            finalText = WordFixes.apply(finalText, WordFixes.cached())
                            finalText = Snippets.apply(finalText, Snippets.cached())
                        }
                        let result = DictationResult(
                            text: finalText,
                            raw: rawText,
                            cleaned: cleaned,
                            durationMs: samples.count / 16,
                            ms: .init(asr: outcome.asrMs, llm: llmMs)
                        )
                        self?.serverFailedAt = nil
                        let timings = self?.record(result, sentUptime: sentUptime, answeredUptime: ProcessInfo.processInfo.systemUptime, streamed: true, direct: true) ?? [:]
                        self?.deliver(result, request: request, timings: timings, to: target, dictation: dictation)
                        return
                    }
                    guard !Task.isCancelled else { return }
                    // Direct stream failed (e.g. token rejected/expired): clear grant and fall back.
                    self?.clearDirectSpeculation()
                    self?.directGrant = nil
                }
                let streamed = await stream?.finish(mode: request.mode, selectedText: request.selectedText)
                guard !Task.isCancelled else { return }
                // A server that said "ready" and then ran out of time is stalled: the Mac writes
                // it up rather than send the whole recording to it again (S2). If the Mac can't,
                // the upload is still tried.
                if streamed == nil, let stream,
                   SpeechRouting.afterStream(wasReady: stream.wasReady, timedOut: stream.timedOut) == .onDevice {
                    self?.serverFailedAt = Date()
                    self?.logger.info("dictation stream ran out of time; writing it up on this Mac")
                    let uploader = client
                    let fallbackRequest = request
                    await self?.writeUpOnDevice(samples, request: fallbackRequest, to: target, dictation: dictation, afterServer: true) { [weak self] in
                        await self?.upload(fallbackRequest, client: uploader, sentUptime: sentUptime, to: target, samples: samples, dictation: dictation)
                    }
                    return
                }
                let result: DictationResult
                if let streamed {
                    result = streamed
                } else {
                    // A stream the server never answered: don't wait 90 s for the upload (A2.3).
                    client.timeout = SpeechRouting.uploadTimeout(streamReady: stream?.wasReady)
                    result = try await client.transcribe(request)
                }
                self?.serverFailedAt = nil
                let timings = self?.record(result, sentUptime: sentUptime, answeredUptime: ProcessInfo.processInfo.systemUptime, streamed: streamed != nil) ?? [:]
                self?.deliver(result, request: request, timings: timings, to: target, dictation: dictation)
            } catch {
                guard !Task.isCancelled else { return }
                let dictationError = error as? DictationError ?? .network(error.localizedDescription)
                // Refused because the member just chose "On this Mac only" on the web: honour it now.
                if SpeechRouting.mayBeKeptOnMac(after: dictationError) {
                    if let choices = try? await client.choices() {
                        guard !Task.isCancelled else { return }
                        SpeechPreference.set(choices.known)
                        DictatePrefs.remember(sendKey: choices.sendKey, sounds: choices.sounds)
                        if choices.keepsSpeechOnMac {
                            await self?.writeUpOnDevice(samples, request: request, to: target, dictation: dictation, tidy: choices.tidiesText)
                            return
                        }
                    } else if case let .server(_, message) = dictationError, message.contains("On this Mac only") {
                        SpeechPreference.set(.init(keepOnMac: true, tidy: false))
                        await self?.writeUpOnDevice(samples, request: request, to: target, dictation: dictation)
                        return
                    }
                }
                if request.selectedText == nil, SpeechRouting.retriesAsCleanUp(after: dictationError, mode: request.mode) {
                    var cleanUp = request
                    cleanUp.mode = .clean
                    if let result = try? await client.transcribe(cleanUp) {
                        let timings = self?.record(result, sentUptime: sentUptime, answeredUptime: ProcessInfo.processInfo.systemUptime) ?? [:]
                        self?.deliver(result, request: cleanUp, timings: timings, to: target, dictation: dictation)
                        return
                    }
                }
                guard SpeechRouting.fallsBackOnDevice(after: dictationError) else {
                    self?.fail(dictationError)
                    return
                }
                // Couldn't reach the server: write it up on this Mac rather than wait (A2.2).
                self?.serverFailedAt = Date()
                await self?.writeUpOnDevice(samples, request: request, to: target, dictation: dictation, afterServer: true)
            }
        }
    }

    /// The recording sent to the server whole, after a stalled stream the Mac couldn't write up
    /// itself (S2): the usual upload, its answer pasted, or the failure kept for Retry.
    private func upload(_ request: DictationRequest, client: DictationClient, sentUptime: TimeInterval, to target: NSRunningApplication?, samples: [Int16], dictation: Int) async {
        var client = client
        client.timeout = SpeechRouting.uploadTimeout(streamReady: true)
        do {
            let result = try await client.transcribe(request)
            serverFailedAt = nil
            let timings = record(result, sentUptime: sentUptime, answeredUptime: ProcessInfo.processInfo.systemUptime)
            deliver(result, request: request, timings: timings, to: target, dictation: dictation)
        } catch {
            fail(error as? DictationError ?? .network(error.localizedDescription))
        }
    }

    /// The Mac's own speech recognition (A2.6 to A2.9). If it can't write it up either, the
    /// recording is kept for Retry, which sends it to the server once the connection is back
    /// (or, for a member on "On this Mac only", tries the Mac again).
    /// `tidy`: the member chose "On this Mac only", so text that needs LLM editing goes to the
    /// server (never the audio); plain text from the downloaded Cohere model is tidied locally
    /// with zero network round-trip.
    /// `orElse`: what to do instead when the Mac can't write it up (S2's upload), in place of
    /// keeping it for Retry.
    private func writeUpOnDevice(
        _ samples: [Int16],
        request: DictationRequest,
        to target: NSRunningApplication?,
        dictation: Int,
        afterServer: Bool = false,
        tidy: Bool = false,
        orElse: (@MainActor () async -> Void)? = nil
    ) async {
        let asrStarted = ProcessInfo.processInfo.systemUptime
        do {
            let outcome = try await OnDeviceSpeech.transcribe(samples)
            guard !Task.isCancelled else { return }
            let text = outcome.text
            if afterServer, text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if let orElse { return await orElse() }
                // The server might have heard what this Mac didn't: keep it for Retry.
                inFlight = nil
                slowTimer?.invalidate()
                glow.finish()
                failed = pending
                pending = nil
                status = .error("Couldn’t send the last dictation")
                overlay.showMessage("Couldn’t reach \(Brand.name) — Retry is in the menu", seconds: 3.5)
                onTest(.failed("Couldn’t reach \(Brand.name) — Retry is in the menu"))
                return
            }
            let heardMs = max(0, Int((ProcessInfo.processInfo.systemUptime - asrStarted) * 1000))
            var result = DictationResult(text: text, raw: text, cleaned: false, durationMs: samples.count / 16, ms: .init(asr: heardMs, llm: 0))
            var cleanupSkipped = true
            var cleanRoundTripMs = 0
            var serverExpanded = false
            if tidy, request.mode != .literal,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if request.mode == .clean,
                   request.selectedText == nil,
                   LocalCleanup.skipsCleanup(text, language: outcome.language, engine: outcome.engine) {
                    // Plain utterance from the downloaded model (or <=3 words from Apple): apply
                    // dictionary casing & chat style locally with zero network/LLM round-trip.
                    let localText = LocalCleanup.tidyShort(
                        text,
                        appName: request.appName,
                        appBundle: request.appBundle,
                        dictionary: Array(SmartSpacing.keptWords())
                    )
                    result = DictationResult(text: localText, raw: text, cleaned: false, durationMs: samples.count / 16, ms: .init(asr: heardMs, llm: 0))
                } else if let connection = pending?.connection, connection == ConnectionStore.connection() {
                    cleanupSkipped = false
                    let cleanStarted = ProcessInfo.processInfo.systemUptime
                    let client = DictationClient(server: connection.server, token: connection.token)
                    var tidied: DictationResult?
                    do {
                        tidied = try await client.clean(text, like: request, engine: outcome.engine)
                    } catch let error as DictationError where request.selectedText == nil && SpeechRouting.retriesAsCleanUp(after: error, mode: request.mode) {
                        // A server older than Write it out refuses the mode: tidy it as Clean up instead.
                        var cleanUp = request
                        cleanUp.mode = .clean
                        tidied = try? await client.clean(text, like: cleanUp, engine: outcome.engine)
                    } catch {}
                    cleanRoundTripMs = max(0, Int((ProcessInfo.processInfo.systemUptime - cleanStarted) * 1000))
                    if let tidied {
                        result = DictationResult(text: tidied.text, raw: text, cleaned: tidied.cleaned, durationMs: samples.count / 16, ms: .init(asr: heardMs, llm: tidied.ms.llm))
                        serverExpanded = true
                    }
                }
            }
            // The server already applied word fixes and snippets when it tidied the text; offline/local, this Mac does.
            if !serverExpanded {
                let applied = Snippets.apply(WordFixes.apply(result.text, WordFixes.cached()), Snippets.cached())
                result = DictationResult(text: applied, raw: result.raw, cleaned: result.cleaned, durationMs: result.durationMs, ms: result.ms)
            }
            let answeredUptime = ProcessInfo.processInfo.systemUptime
            let capture = captureTimings()
            let timings = DictationTimings.onDevice(
                audioMs: samples.count / 16,
                onDeviceMs: heardMs,
                onDeviceModel: outcome.engine == .model,
                cleanupSkipped: cleanupSkipped,
                cleanRoundTripMs: cleanRoundTripMs,
                serverLlmMs: result.ms.llm,
                keyUpToTextMs: elapsedMs(from: keyUpUptime, to: answeredUptime),
                pressToFirstBufferMs: capture.firstBufferMs,
                pressToUsableAudioMs: capture.usableAudioMs
            )
            persistTimings(timings)
            deliver(result, request: request, timings: timings, to: target, dictation: dictation, onDevice: true)
        } catch {
            guard !Task.isCancelled else { return }
            if let orElse { return await orElse() }
            inFlight = nil
            slowTimer?.invalidate()
            glow.finish()
            failed = pending
            pending = nil
            status = .error("Couldn’t write up the last dictation")
            let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            overlay.showMessage(message, seconds: 4.5)
            onTest(.failed(message))
        }
    }

    // MARK: Timing (numbers only, never the text)

    /// Monotonic uptime when the user released the key (nil on retries).
    private var keyUpUptime: TimeInterval?
    /// The live stream of the dictation being recorded, if one could be opened.
    private var stream: DictationStream?
    /// Direct Mac → Deepgram stream when a short-lived server-minted grant is cached.
    private var directStream: DirectDeepgramStream?
    private var directGrant: DirectSpeechGrant?
    /// Live dictation mode chosen for the active recording (docs/PLAN-live-dictation.md).
    private var activeLiveMode: LiveTextMode = .off
    /// Tracks phrases already typed directly into the focused app during live typing.
    private var liveTracker = LiveTypingTracker()
    /// True if live typing lost Accessibility or the member switched apps mid-dictation.
    private var liveTypedFailed = false
    /// Cursor context read at start of recording for live typing.
    private var liveAround: TextAround.Around?
    /// Live on-device recognizer for captions when offline / "On this Mac only".
    private var liveApple: LiveAppleSpeech.Holder?
    private let logger = Logger(subsystem: "dev.hotsauce.dictate", category: "timing")

    private func elapsedMs(from start: TimeInterval?, to end: TimeInterval) -> Int {
        guard let start else { return -1 }
        return max(0, Int((end - start) * 1000))
    }

    private func captureTimings() -> (firstBufferMs: Int?, usableAudioMs: Int?) {
        guard let pressedAt else { return (nil, nil) }
        return (
            firstBufferAt.map { max(0, Int(($0 - pressedAt) * 1000)) },
            firstUsableAt.map { max(0, Int(($0 - pressedAt) * 1000)) }
        )
    }

    private func persistTimings(_ timings: [String: Int]) {
        var timings = timings
        // AirPods: whether stereo call mode was already held ready (1) or switched to now (2), and
        // how long that took (docs/PLAN-airpods-instant-mic.md).
        if recorder.inputTransport == .bluetooth, let headset = HeadsetReady.shared.lastStart {
            timings["headsetStep"] = headset.step
            timings["headsetMs"] = headset.ms
        }
        logger.log("dictation \(String(describing: timings.sorted { $0.key < $1.key }), privacy: .public)")
        // The last few, for `defaults read dev.hotsauce.dictate timings`.
        var recent = UserDefaults.standard.array(forKey: "timings") as? [[String: Int]] ?? []
        recent.insert(timings, at: 0)
        UserDefaults.standard.set(Array(recent.prefix(20)), forKey: "timings")
    }

    /// Opens the HTTPS connection while the member is still talking, so the upload doesn't wait
    /// for DNS and TLS. URLSession keeps it alive for the request that follows.
    private func prewarm() {
        if let server = ConnectionStore.connection()?.server {
            var request = URLRequest(url: server.appendingPathComponent("api/health"), timeoutInterval: 5)
            request.httpMethod = "GET"
            URLSession.shared.dataTask(with: request).resume()
        }
        if route == .server, let grant = directGrant, grant.isUsable(),
           lastDeepgramPrewarmAt.map({ Date().timeIntervalSince($0) >= 45 }) ?? true,
           var components = URLComponents(url: grant.url, resolvingAgainstBaseURL: false) {
            components.scheme = "https"
            components.path = "/"
            components.query = nil
            if let httpsURL = components.url {
                lastDeepgramPrewarmAt = Date()
                var dgReq = URLRequest(url: httpsURL, timeoutInterval: 5)
                dgReq.httpMethod = "HEAD"
                URLSession.shared.dataTask(with: dgReq).resume()
            }
        }
    }

    private func record(_ result: DictationResult, sentUptime: TimeInterval, answeredUptime: TimeInterval, streamed: Bool? = nil, direct: Bool? = nil) -> [String: Int] {
        let capture = captureTimings()
        let timings = DictationTimings.server(
            audioMs: result.durationMs,
            keyUpToSendMs: elapsedMs(from: keyUpUptime, to: sentUptime),
            roundTripMs: elapsedMs(from: sentUptime, to: answeredUptime),
            serverAsrMs: result.ms.asr,
            serverLlmMs: result.ms.llm,
            keyUpToTextMs: elapsedMs(from: keyUpUptime, to: answeredUptime),
            streamed: streamed,
            direct: direct,
            pressToFirstBufferMs: capture.firstBufferMs,
            pressToUsableAudioMs: capture.usableAudioMs
        )
        persistTimings(timings)
        return timings
    }

    /// A Return is a second destructive action. A focus change, replacement that did
    /// not land, or uncertain AX result leaves a draft for the member to send.
    private func sendIfInserted(_ text: String, into target: NSRunningApplication?, around: TextAround.Around?) {
        let currentTake = take
        let connection = recordingConnection
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 200_000_000)
            let pid = target?.processIdentifier
            let current = await Inserter.readAround(pid: pid)
            guard let self, self.take == currentTake, !self.recorder.isActive,
                  connection == ConnectionStore.connection() else { return }
            guard let pid, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  Permissions.accessibilityGranted, around?.containsInsertion(text, in: current) == true else {
                self.overlay.showMessage("Couldn’t confirm the paste — check the draft before sending")
                return
            }
            Inserter.pressReturn()
        }
    }

    private func deliver(
        _ result: DictationResult,
        request: DictationRequest,
        timings: [String: Int],
        to target: NSRunningApplication?,
        dictation: Int,
        onDevice: Bool = false
    ) {
        guard !Task.isCancelled, let current = pending else { return }
        inFlight = nil
        pending = nil
        guard current.connection == ConnectionStore.connection() else {
            status = .idle
            glow.finish()
            slowTimer?.invalidate()
            overlay.showMessage("Connection changed — dictation cancelled")
            return
        }
        let owner = current.connection.owner
        let editFailed = request.selectedText != nil && (!result.cleaned || result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        if editFailed {
            failed = current
        } else if failed?.request.audio == request.audio {
            failed = nil
        }
        status = .idle
        // The paste follows straight away; the fade overlaps it.
        glow.finish()
        slowTimer?.invalidate()
        let sending = sendAfterPaste
        sendAfterPaste = false
        var tracker = liveTracker
        // Once any phrase was live-typed into `target`, always deliver only the untyped remainder
        // (never re-paste the whole transcript on top of already-typed words, even after an app switch).
        let wasLiveTyped = tracker.typedAny
        let startAround = liveAround
        liveTracker = LiveTypingTracker()
        liveTypedFailed = false
        liveAround = nil

        if wasLiveTyped {
            guard pasteOnce.claim(dictation) else { return }
            let typed = tracker.typedText
            let tail = tracker.remainder(
                finalRaw: result.raw,
                beforeCursor: startAround?.before,
                afterCursor: startAround?.after,
                keepWords: SmartSpacing.keptWords(),
                fixes: WordFixes.cached(),
                snippets: Snippets.cached()
            )
            let takeNow = take
            Task { @MainActor [weak self] in
                let fresh = await Inserter.readAround(pid: target?.processIdentifier)
                guard let self, current.connection == ConnectionStore.connection(),
                      self.take == takeNow, !self.recorder.isActive else { return }
                if let tail, !tail.isEmpty {
                    guard startAround?.containsInsertion(typed, in: fresh) == true,
                          Inserter.typeLive(tail, into: target) else {
                        Inserter.copy(tail)
                        self.overlay.showMessage("Copied remaining — press ⌘V")
                        self.onTest(.failed("Your remaining words were copied: click in the box, then press ⌘V"))
                        return
                    }
                }
                self.overlay.hide()
                if sending { self.sendIfInserted(tracker.typedText, into: target, around: startAround) }
                self.onTest(.text(ms: timings["keyUpToTextMs"] ?? -1))
            }
            let rawText = result.raw.trimmingCharacters(in: .whitespacesAndNewlines)
            let recordedText = Snippets.apply(WordFixes.apply(result.raw.isEmpty ? result.text : result.raw, WordFixes.cached()), Snippets.cached())
            history.add(DictationRecord(
                date: Date(),
                text: recordedText,
                cleaned: false,
                appName: request.appName,
                appBundle: request.appBundle,
                audioMs: result.durationMs,
                timings: timings,
                onDevice: nil,
                raw: rawText.isEmpty ? nil : rawText,
                owner: owner
            ))
            onHistoryChange()
            return
        }

        if editFailed {
            _ = pasteOnce.claim(dictation)
            let message = "Edit failed — selection unchanged. Retry is in the menu"
            overlay.showMessage(message, seconds: 3.5)
            onTest(.failed(message))
            return
        }
        let text = result.text
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            overlay.showMessage("Didn’t catch anything", seconds: 1.5)
            onTest(.failed("Didn’t catch anything"))
            return
        }
        // Fitted to the text around the cursor (read concurrently since key-up), then pasted here.
        let pid = (target ?? NSWorkspace.shared.frontmostApplication)?.processIdentifier
        let takeNow = take
        Task { @MainActor [weak self] in
            let axWaitStarted = ProcessInfo.processInfo.systemUptime
            let around = await current.around.value
            let hasSelection = around?.hasSelection == true
            let editable = around?.isEditable == true
            let fresh = (hasSelection && !editable) ? nil : await Inserter.readAround(pid: pid)
            let unchanged = SelectedText.targetSafeToPaste(
                hasSelectedText: hasSelection,
                isEditable: editable,
                canVerifyCaret: around?.canVerifyTarget == true,
                sameTarget: around?.sameTarget(in: fresh) == true,
                freshHasSelection: fresh?.hasSelection == true
            )
            let delivery = SelectedText.delivery(
                hasSelectedText: hasSelection,
                isEditable: editable,
                mode: request.mode,
                cleaned: request.selectedText != nil && result.cleaned,
                complete: around?.incomplete != true,
                targetUnchanged: unchanged && target != nil
            )
            let axWaitMs = max(0, Int((ProcessInfo.processInfo.systemUptime - axWaitStarted) * 1000))
            // Already put in (or copied) once: never again, Return or not.
            guard let self, current.connection == ConnectionStore.connection(),
                  self.pasteOnce.claim(dictation) else { return }
            if case let .copyOnly(message) = delivery {
                Inserter.copy(text)
                if self.take == takeNow, !self.recorder.isActive {
                    self.overlay.showMessage(message, seconds: 3.0)
                }
                let totalMs = timings["keyUpToTextMs"].map { $0 >= 0 ? $0 + axWaitMs : $0 } ?? -1
                self.onTest(.text(ms: totalMs))
                return
            }
            let fitted: String
            if let original = around?.rawSelection {
                fitted = SelectedText.replacement(text, in: original)
            } else {
                fitted = Inserter.fit(text, around: around)
            }
            // A new dictation started while the text was being fitted: don't type into it or hide
            // its pill. The words wait on the clipboard.
            guard self.take == takeNow, !self.recorder.isActive else {
                Inserter.copy(fitted)
                return
            }
            switch Inserter.insert(fitted, into: target) {
            case .pasted:
                self.overlay.hide()
                if sending { self.sendIfInserted(fitted, into: target, around: around) }
                let totalMs = timings["keyUpToTextMs"].map { $0 >= 0 ? $0 + axWaitMs : $0 } ?? -1
                self.onTest(.text(ms: totalMs))
            case .copied:
                self.overlay.showMessage(sending ? "Not sent: you’re in another app. Copied — press ⌘V" : "Copied — press ⌘V")
                self.onTest(.failed("Your words were copied, not typed: click in the box, then press ⌘V"))
            }
        }
        // While the paste is fitted, so writing history never delays the text.
        let rawText = result.raw.trimmingCharacters(in: .whitespacesAndNewlines)
        history.add(DictationRecord(
            date: Date(),
            text: text,
            cleaned: result.cleaned,
            appName: request.appName,
            appBundle: request.appBundle,
            audioMs: result.durationMs,
            timings: timings,
            onDevice: onDevice ? true : nil,
            raw: rawText.isEmpty ? nil : rawText,
            owner: owner
        ))
        onHistoryChange()
    }

    private func fail(_ dictationError: DictationError) {
        guard !Task.isCancelled else { return }
        inFlight = nil
        slowTimer?.invalidate()
        sendAfterPaste = false
        liveTracker = LiveTypingTracker()
        liveTypedFailed = false
        liveAround = nil
        glow.finish()
        defer { pending = nil }
        if dictationError.isRetryable {
            failed = pending
            status = .error("Couldn’t send the last dictation")
            overlay.showMessage("Couldn’t reach \(Brand.name) — Retry is in the menu", seconds: 3.5)
            onTest(.failed("Couldn’t reach \(Brand.name) — Retry is in the menu"))
        } else if dictationError == .notConnected {
            failed = nil
            directGrant = nil
            ConnectionStore.delete()
            refreshChoices(newConnection: true)
            status = .error("Not connected")
            overlay.showMessage("Disconnected — connect again at your workspace’s /dictate page", seconds: 3.5)
            onTest(.failed("Disconnected — connect again at your workspace’s /dictate page"))
        } else {
            failed = nil
            status = .error(dictationError.localizedDescription)
            overlay.showMessage(dictationError.localizedDescription, seconds: 3.5)
            onTest(.failed(dictationError.localizedDescription))
        }
    }

    func pasteLast() {
        guard let text = lastText else { return }
        // The menu has just closed; the app behind it is frontmost again.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            if Inserter.insert(text, into: nil) == .copied { self.overlay.showMessage("Copied — press ⌘V") }
        }
    }

    func showMessage(_ text: String) {
        overlay.showMessage(text)
    }
}
