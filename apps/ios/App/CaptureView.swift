import AVFoundation
import HotsauceKit
import MediaPlayer
import SwiftUI
import UIKit

/// Reusable wakeup signal between the audio tap thread and the WebSocket drain loop so
/// multiple WebSocket reconnects can await new PCM bytes without exhausting a single AsyncStream.
private final class RingWakeup: @unchecked Sendable {
    private let lock = NSLock()
    private var pending = false
    private var waiter: CheckedContinuation<Void, Never>?

    func notify() {
        let continuation: CheckedContinuation<Void, Never>? = lock.withLock {
            if let existing = waiter {
                waiter = nil
                return existing
            }
            pending = true
            return nil
        }
        continuation?.resume()
    }

    func wait() async {
        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let resumeNow: Bool = lock.withLock {
                    if pending || Task.isCancelled {
                        pending = false
                        return true
                    }
                    waiter = cont
                    return false
                }
                if resumeNow { cont.resume() }
            }
        } onCancel: {
            let continuation: CheckedContinuation<Void, Never>? = lock.withLock {
                let existing = waiter
                waiter = nil
                return existing
            }
            continuation?.resume()
        }
    }

    func reset() {
        let continuation: CheckedContinuation<Void, Never>? = lock.withLock {
            pending = false
            let existing = waiter
            waiter = nil
            return existing
        }
        continuation?.resume()
    }
}

/// Captures microphone audio on the audio thread, resamples to 16 kHz mono Int16, appends into
/// a 5-minute rolling `AudioRingBuffer`, and wakes the WebSocket streamer.
private final class AudioFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var converter: StreamingResampler
    private var paused = false
    let ring: AudioRingBuffer
    private let wakeup: RingWakeup

    init(rate: Double, ring: AudioRingBuffer, wakeup: RingWakeup) {
        self.converter = StreamingResampler(inputRate: rate)
        self.ring = ring
        self.wakeup = wakeup
    }

    func setPaused(_ value: Bool) {
        lock.withLock { paused = value }
    }

    func setInputRate(_ rate: Double) {
        guard rate > 0 else { return }
        let pcm: Data? = lock.withLock {
            let tail = converter.finish()
            converter = StreamingResampler(inputRate: rate)
            guard !tail.isEmpty, !paused else { return nil }
            return tail.withUnsafeBytes { Data($0) }
        }
        if let pcm {
            ring.append(pcm)
            wakeup.notify()
        }
    }

    /// Freeze the tap and append its last samples before deciding how many bytes to save.
    func finish() {
        lock.withLock {
            paused = true
            let tail = converter.finish()
            if !tail.isEmpty { ring.append(tail.withUnsafeBytes { Data($0) }) }
        }
    }

    func tap() -> AVAudioNodeTapBlock {
        { [self] buffer, _ in
            guard let data = buffer.floatChannelData else { return }
            let frames = Int(buffer.frameLength)
            guard frames > 0 else { return }
            let channelCount = max(1, Int(buffer.format.channelCount))
            let channels = (0..<channelCount).map {
                Array(UnsafeBufferPointer(start: data[$0], count: frames))
            }
            let mono = StreamingResampler.downmix(channels)
            lock.withLock {
                guard !paused else { return }
                let samples = converter.process(mono)
                guard !samples.isEmpty else { return }
                ring.append(samples.withUnsafeBytes { Data($0) })
                wakeup.notify()
            }
        }
    }
}

enum CaptureMode: Equatable {
    case meeting(CalendarItem?)
    case voiceNote

    var isVoiceNote: Bool {
        if case .voiceNote = self { return true }
        return false
    }

    var event: CalendarItem? {
        if case let .meeting(item) = self { return item }
        return nil
    }
}

@Observable @MainActor
final class MeetingCapture {
    enum Phase: Equatable { case idle, connecting, recording, paused, saving, retry, saved, endedElsewhere }
    var phase = Phase.idle
    var problem: String?
    var lines = ""
    var partial = ""
    var started = Date()
    var online = true
    var interrupted = false

    private let engine = AVAudioEngine()
    private var silentNode: AVAudioSourceNode?
    private let ring = AudioRingBuffer()
    private let wakeup = RingWakeup()
    private var activeSocket: URLSessionWebSocketTask?
    private var sessionID: String?
    private var streamTask: Task<Void, Never>?
    private var feed: AudioFeed?
    private var activeAudio = false
    private var tapInstalled = false
    private var draining = false
    private var dismissed = false
    private var observers: [NSObjectProtocol] = []
    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    private var saveBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var currentTitle = ""
    private var isVoiceNote = false
    private var activeAPI: WorkspaceClient?
    private var activeListener: Listener?

    private struct Session: Decodable { let id: String }

    var isLive: Bool { phase == .recording || phase == .paused }
    var needsPartialSaveConsent: Bool { ring.droppedBytes > 0 && !ring.hasUnconfirmed }
    private var shouldKeepStreaming: Bool { isLive || draining }

    func start(api: WorkspaceClient, listener: Listener, mode: CaptureMode, title: String) async {
        guard phase == .idle, listener.canOpenVoiceNote else { return }
        phase = .connecting
        problem = nil
        online = false
        interrupted = false
        draining = false
        isVoiceNote = mode.isVoiceNote
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        currentTitle = trimmed.isEmpty ? (mode.isVoiceNote ? "Voice note" : "In-person meeting") : trimmed
        activeAPI = api
        activeListener = listener

        if listener.status == .ready { listener.stop() }
        listener.meetingActive = true

        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "Allow microphone access in iPhone Settings to record."
            listener.meetingActive = false
            phase = .idle
            return
        }

        ring.reset()
        wakeup.reset()

        // Activate the background audio session and engine immediately inside the user gesture so
        // locking the phone right after tapping Start never suspends the session handshake.
        do {
            try startAudioEngine()
            installAudioObservers()
        } catch {
            cleanupAudio()
            listener.meetingActive = false
            problem = "Couldn’t start the microphone. Check your microphone settings and try again."
            phase = .idle
            return
        }

        do {
            var fields = ["tz": TimeZone.current.identifier]
            if mode.isVoiceNote {
                fields["template"] = "voice-note"
            } else {
                fields["title"] = currentTitle
                if let eventID = mode.event?.id { fields["calendarEventId"] = eventID }
            }
            let data = try await api.write(["meetings", "sessions"], fields: fields)
            guard !dismissed else {
                cleanupAudio()
                listener.meetingActive = false
                phase = .idle
                return
            }
            let id = try JSONDecoder().decode(Session.self, from: data).id
            sessionID = id
            started = Date()
            phase = .recording
            configureLockScreenControls()
            updateNowPlaying()
            startStream(api: api, id: id)
        } catch {
            cleanupAudio()
            listener.meetingActive = false
            problem = "Couldn’t start recording. Check your connection and transcription settings."
            phase = .idle
        }
    }

    private func startStream(api: WorkspaceClient, id: String) {
        streamTask = Task { [weak self] in
            await self?.runStreamLoop(api: api, sessionID: id)
        }
    }

    func togglePause() {
        guard phase == .recording || phase == .paused else { return }
        let nextPaused = phase == .recording
        phase = nextPaused ? .paused : .recording
        feed?.setPaused(nextPaused || interrupted)
        if !nextPaused, !interrupted {
            restartAudioEngineIfNeeded()
        }
        updateNowPlaying()
        // Only the writer started by 'ready' sends controls. Reconnect uses the latest phase.
        wakeup.notify()
    }

    func disappear(api: WorkspaceClient, listener: Listener) {
        dismissed = true
        if isLive || phase == .connecting {
            Task { await finish(api: api, listener: listener) }
        }
    }

    /// Stops locally without calling `/stop` when the server or another device already ended or
    /// took over the session (close codes 4401/4403/4404/4409 or server state stopped/saved).
    private func endElsewhere(message: String) {
        guard phase != .saved, phase != .endedElsewhere else { return }
        draining = false
        phase = .endedElsewhere
        problem = message
        streamTask?.cancel()
        streamTask = nil
        activeSocket?.cancel(with: .normalClosure, reason: nil)
        activeSocket = nil
        clearLockScreenControls()
        cleanupAudio()
        activeListener?.meetingActive = false
    }

    func finish(api: WorkspaceClient, listener: Listener, acceptPartial: Bool = false) async {
        guard phase != .saving, phase != .saved, phase != .endedElsewhere else { return }
        guard let id = sessionID else {
            cleanupAudio()
            listener.meetingActive = false
            phase = .idle
            return
        }

        beginSaveBackgroundTask()
        defer { endSaveBackgroundTask() }

        feed?.finish()
        stopMicInputOnly()
        clearLockScreenControls()
        phase = .saving
        problem = nil

        // Keep the stream alive through a dropped connection. Retry starts a new connection
        // from the server's offset, never from the last locally queued write.
        draining = true
        if !online { await stopStream() }
        if streamTask == nil && ring.hasUnconfirmed { startStream(api: api, id: id) }
        wakeup.notify()
        let deadline = ContinuousClock.now + .seconds(18)
        while phase == .saving && ring.hasUnconfirmed && ContinuousClock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { break }
        }
        draining = false
        await stopStream()
        cleanupAudio()
        listener.meetingActive = false

        guard phase == .saving else { return }
        guard !ring.hasUnconfirmed else {
            problem = "Audio is still on this iPhone. Keep this screen open and retry when connected."
            phase = .retry
            return
        }
        if needsPartialSaveConsent && !acceptPartial {
            problem = "The outage lasted longer than the five-minute buffer. Part of the recording is missing."
            phase = .retry
            return
        }
        do {
            try await api.write(["meetings", "sessions", id, "stop"])
            if needsPartialSaveConsent { problem = "Saved the available audio. Part of the recording is missing." }
            phase = .saved
        } catch {
            problem = "The microphone is off. Couldn’t confirm the save. Tap Retry save when connected."
            phase = .retry
        }
    }

    private func stopStream() async {
        streamTask?.cancel()
        activeSocket?.cancel(with: .goingAway, reason: nil)
        await streamTask?.value
        streamTask = nil
        activeSocket = nil
        online = false
    }

    private func beginSaveBackgroundTask() {
        endSaveBackgroundTask()
        saveBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "SaveHotsauceRecording") { [weak self] in
            Task { @MainActor [weak self] in
                self?.endSaveBackgroundTask()
            }
        }
    }

    private func endSaveBackgroundTask() {
        guard saveBackgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(saveBackgroundTask)
        saveBackgroundTask = .invalid
    }

    // MARK: - Background audio engine & interruption recovery

    private func startAudioEngine(fullReset: Bool = false) throws {
        let audio = AVAudioSession.sharedInstance()
        // `.playAndRecord` without `.mixWithOthers` lets iOS show Lock Screen Now Playing controls
        // (Pause / Resume / Stop) while keeping microphone capture alive with the screen locked.
        try audio.setCategory(.playAndRecord, mode: .default, options: [.allowBluetooth, .defaultToSpeaker])
        try audio.setActive(true)
        activeAudio = true

        if fullReset, let oldNode = silentNode {
            engine.detach(oldNode)
            silentNode = nil
        }

        // Attach a zero-amplitude silent source node so iOS keeps the Now Playing session active.
        if silentNode == nil {
            let node = AVAudioSourceNode { _, _, _, audioBufferList -> OSStatus in
                let abl = UnsafeMutableAudioBufferListPointer(audioBufferList)
                for buf in abl {
                    if let ptr = buf.mData { memset(ptr, 0, Int(buf.mDataByteSize)) }
                }
                return noErr
            }
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: nil)
            silentNode = node
        }

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else {
            throw URLError(.cannotDecodeContentData)
        }
        let source = feed ?? AudioFeed(rate: format.sampleRate, ring: ring, wakeup: wakeup)
        source.setInputRate(format.sampleRate)
        source.setPaused(phase == .paused || interrupted)
        feed = source
        if tapInstalled {
            input.removeTap(onBus: 0)
            tapInstalled = false
        }
        input.installTap(onBus: 0, bufferSize: 2048, format: format, block: source.tap())
        tapInstalled = true
        engine.prepare()
        try engine.start()
    }

    private func restartAudioEngineIfNeeded(fullReset: Bool = false) {
        guard isLive, !interrupted else { return }
        do {
            try startAudioEngine(fullReset: fullReset)
        } catch {
            problem = "Audio paused after a route change. Tap Resume if needed."
        }
    }

    private func installAudioObservers() {
        removeAudioObservers()
        let nc = NotificationCenter.default
        observers.append(
            nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let rawType = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                let rawOption = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
                MainActor.assumeIsolated {
                    self?.handleInterruption(rawType: rawType, rawOption: rawOption)
                }
            }
        )
        observers.append(
            nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.restartAudioEngineIfNeeded(fullReset: false)
                }
            }
        )
        observers.append(
            nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.restartAudioEngineIfNeeded(fullReset: true)
                }
            }
        )
    }

    private func handleInterruption(rawType: UInt?, rawOption: UInt?) {
        guard isLive, let rawType, let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
        defer { wakeup.notify() }
        switch type {
        case .began:
            interrupted = true
            feed?.setPaused(true)
            updateNowPlaying()
        case .ended:
            interrupted = false
            let shouldResume = rawOption.map { AVAudioSession.InterruptionOptions(rawValue: $0).contains(.shouldResume) } ?? true
            if phase == .recording {
                if shouldResume {
                    restartAudioEngineIfNeeded(fullReset: false)
                } else {
                    phase = .paused
                    feed?.setPaused(true)
                }
            }
            updateNowPlaying()
        @unknown default:
            break
        }
    }

    private func removeAudioObservers() {
        for token in observers { NotificationCenter.default.removeObserver(token) }
        observers.removeAll()
    }

    private func stopMicInputOnly() {
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        feed = nil
    }

    private func cleanupAudio() {
        removeAudioObservers()
        stopMicInputOnly()
        wakeup.reset()
        engine.stop()
        if let node = silentNode {
            engine.detach(node)
            silentNode = nil
        }
        if activeAudio {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            activeAudio = false
        }
    }

    // MARK: - Lock Screen Now Playing & Remote Controls

    private func configureLockScreenControls() {
        clearLockScreenControls()
        let center = MPRemoteCommandCenter.shared()
        center.pauseCommand.isEnabled = true
        center.playCommand.isEnabled = true
        center.togglePlayPauseCommand.isEnabled = true
        center.stopCommand.isEnabled = true

        remoteTargets.append((center.pauseCommand, center.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.phase == .recording else { return }
                self.togglePause()
            }
            return .success
        }))
        remoteTargets.append((center.playCommand, center.playCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.phase == .paused else { return }
                self.togglePause()
            }
            return .success
        }))
        remoteTargets.append((center.togglePlayPauseCommand, center.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isLive else { return }
                self.togglePause()
            }
            return .success
        }))
        remoteTargets.append((center.stopCommand, center.stopCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.isLive, let api = self.activeAPI, let listener = self.activeListener else { return }
                await self.finish(api: api, listener: listener)
            }
            return .success
        }))
    }

    private func updateNowPlaying() {
        guard isLive else { return }
        let kind = isVoiceNote ? "Voice note" : "Meeting"
        let stateLabel = interrupted ? "Interrupted" : (phase == .paused ? "Paused" : "Recording")
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: currentTitle,
            MPMediaItemPropertyArtist: "Hotsauce · \(kind) (\(stateLabel))",
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: Date().timeIntervalSince(started),
            MPNowPlayingInfoPropertyPlaybackRate: (phase == .recording && !interrupted) ? 1.0 : 0.0,
        ]
    }

    private func clearLockScreenControls() {
        for (command, target) in remoteTargets {
            command.removeTarget(target)
            command.isEnabled = false
        }
        remoteTargets.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    // MARK: - Resilient WebSocket loop with resumeFrom replay

    private func runStreamLoop(api: WorkspaceClient, sessionID: String) async {
        var backoff = ReconnectBackoff()
        while !Task.isCancelled && shouldKeepStreaming {
            var ws: URLSessionWebSocketTask?
            do {
                let socket = try makeSocket(api: api, sessionID: sessionID)
                ws = socket
                activeSocket = socket
                socket.resume()
                try await socket.send(.string(api.socketAuth()))

                guard case .string(let readyText) = try await socket.receive(),
                      case let .ready(resumeFromMe) = MeetingProtocol.decode(readyText) else {
                    throw URLError(.badServerResponse)
                }

                backoff.reset()
                online = true
                problem = nil
                ring.markServerResume(serverBytes: resumeFromMe)
                try await withThrowingTaskGroup(of: Void.self) { group in
                    group.addTask { [weak self] in
                        guard let self else { return }
                        try await self.writeReadySocket(socket)
                    }
                    group.addTask {
                        while !Task.isCancelled {
                            try await Task.sleep(for: .seconds(25))
                            let ok = await MeetingProtocol.boundedPing(timeout: .seconds(8)) { reply in
                                socket.sendPing { error in reply(error == nil) }
                            }
                            if !ok { throw URLError(.timedOut) }
                        }
                    }
                    group.addTask { [weak self] in
                        while !Task.isCancelled {
                            let message = try await socket.receive()
                            guard case .string(let text) = message,
                                  let event = MeetingProtocol.decode(text) else { continue }
                            await MainActor.run {
                                guard self?.activeSocket === socket else { return }
                                self?.handleServerEvent(event)
                            }
                        }
                    }
                    do {
                        _ = try await group.next()
                        group.cancelAll()
                        socket.cancel(with: .goingAway, reason: nil)
                    } catch {
                        group.cancelAll()
                        socket.cancel(with: .goingAway, reason: nil)
                        throw error
                    }
                }
            } catch {
                let closeCode = ws?.closeCode.rawValue ?? activeSocket?.closeCode.rawValue ?? 0
                ws?.cancel(with: .goingAway, reason: nil)
                if activeSocket === ws { activeSocket = nil }
                guard !Task.isCancelled, shouldKeepStreaming else { break }
                if MeetingProtocol.isFatalCloseCode(closeCode) {
                    let message = closeCode == 4409
                        ? "Another device took over this recording."
                        : "This recording ended on the server."
                    endElsewhere(message: message)
                    break
                }
                online = false
                let delay = backoff.nextDelay()
                try? await Task.sleep(for: .seconds(delay))
                continue
            }

            // If the task group exited without throwing while still live, clean up and back off.
            ws?.cancel(with: .goingAway, reason: nil)
            if activeSocket === ws { activeSocket = nil }
            guard !Task.isCancelled, shouldKeepStreaming else { break }
            online = false
            let delay = backoff.nextDelay()
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    private func writeReadySocket(_ socket: URLSessionWebSocketTask) async throws {
        var controls = MeetingProtocol.PauseControl()
        var requestedSync = false
        while !Task.isCancelled && shouldKeepStreaming {
            if isLive, let command = controls.next(paused: phase == .paused || interrupted, ready: online) {
                try await socket.send(.string(command))
            }
            try await drainRing(ws: socket)
            if draining && !requestedSync && !ring.hasUnsent && ring.hasUnconfirmed {
                try await socket.send(.string(#"{"type":"sync"}"#))
                requestedSync = true
            }
            await wakeup.wait()
        }
    }

    private func drainRing(ws: URLSessionWebSocketTask) async throws {
        while ring.hasUnsent {
            let from = ring.sentBytes
            let chunks = ring.read(from: from)
            if chunks.isEmpty { break }
            for chunk in chunks {
                try Task.checkCancellation()
                let frame = MeetingProtocol.encodeAudioFrame(chunk.data)
                try await ws.send(.data(frame))
                ring.markSent(upTo: chunk.offset + chunk.data.count)
            }
        }
    }

    private func handleServerEvent(_ event: MeetingProtocol.ServerEvent) {
        switch event {
        case .ready:
            break
        case let .synced(count):
            guard draining else { return }
            ring.markServerResume(serverBytes: count)
            if ring.hasUnconfirmed { activeSocket?.cancel(with: .goingAway, reason: nil) }
        case let .segment(text, final):
            if final {
                lines += text + "\n"
                partial = ""
            } else {
                partial = text
            }
        case let .state(state):
            if (state == "stopped" || state == "saved") && isLive {
                endElsewhere(message: "This recording was stopped on another device.")
            }
        case let .error(message):
            problem = message
        }
    }

    private func makeSocket(api: WorkspaceClient, sessionID: String) throws -> URLSessionWebSocketTask {
        var parts = URLComponents(url: api.server, resolvingAgainstBaseURL: false)
        parts?.scheme = api.server.scheme == "https" ? "wss" : "ws"
        guard let origin = parts?.url else { throw URLError(.badURL) }
        let address = origin.appending(path: "ws/meetings").appending(component: sessionID)
        return URLSession.shared.webSocketTask(with: URLRequest(url: address, timeoutInterval: 20))
    }
}

struct CaptureView: View {
    let api: WorkspaceClient
    let mode: CaptureMode
    @Environment(Listener.self) private var listener
    @Environment(\.dismiss) private var dismiss
    @State private var capture = MeetingCapture()
    @State private var title = ""
    @State private var consent = false
    @State private var autoStarted = false
    @State private var confirmDiscard = false
    private var locked: Bool { [.connecting, .recording, .paused, .saving, .retry].contains(capture.phase) }

    init(api: WorkspaceClient, event: CalendarItem?) {
        self.api = api
        self.mode = .meeting(event)
    }

    init(api: WorkspaceClient, mode: CaptureMode) {
        self.api = api
        self.mode = mode
    }

    var body: some View {
        NavigationStack {
            Form {
                if capture.phase == .idle {
                    if mode.isVoiceNote {
                        Text("Records with your screen locked or in another app. Pause or stop right from the Lock Screen.")
                        if !listener.canOpenVoiceNote { Text("Finish keyboard dictation first.") }
                        Button("Start voice note") {
                            Task { await capture.start(api: api, listener: listener, mode: mode, title: "") }
                        }.disabled(!listener.canOpenVoiceNote)
                    } else {
                        TextField("Meeting title", text: $title)
                        Text("Records this phone’s microphone — even with the screen locked — and streams audio to your workspace for transcription. Your workspace’s audio retention settings apply.")
                        Toggle("Everyone agreed to recording", isOn: $consent)
                        if !listener.canOpenVoiceNote { Text("Finish keyboard dictation first.") }
                        Button("Start recording") {
                            Task { await capture.start(api: api, listener: listener, mode: mode, title: title) }
                        }.disabled(!consent || !listener.canOpenVoiceNote || title.trimmingCharacters(in: .whitespaces).isEmpty || title.count > 200)
                    }
                } else if capture.isLive {
                    HStack {
                        Label(
                            capture.interrupted ? "Paused by call" : capture.phase == .paused ? "Paused" : "Recording",
                            systemImage: capture.phase == .paused ? "pause.circle" : "record.circle"
                        )
                        .foregroundStyle(capture.phase == .paused ? Color.secondary : Color.red)
                        Spacer()
                        Text(capture.started, style: .timer).monospacedDigit()
                    }
                    Text("You can lock your screen — Hotsauce keeps recording in the background, with Pause and Stop on your Lock Screen.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    if !capture.online {
                        Label("Offline — keeping up to 5 min of audio on this iPhone until reconnected.", systemImage: "wifi.slash")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button(capture.phase == .paused ? "Resume" : "Pause") {
                        capture.togglePause()
                    }
                    Button("Stop and save", role: .destructive) { stop() }
                } else if capture.phase == .saved {
                    Label(mode.isVoiceNote ? "Voice note saved" : "Meeting saved", systemImage: "checkmark.circle")
                } else if capture.phase == .endedElsewhere {
                    Label("Recording ended", systemImage: "info.circle")
                } else if capture.phase == .retry {
                    if capture.needsPartialSaveConsent {
                        Button("Save available audio") { stop(acceptPartial: true) }
                    } else {
                        Button("Retry save") { stop() }
                    }
                    Button("Discard unsaved audio", role: .destructive) { confirmDiscard = true }
                } else {
                    ProgressView(capture.phase == .saving ? "Saving…" : "Starting…")
                }
                if let problem = capture.problem { Text(problem).foregroundStyle(.secondary) }
                if !capture.lines.isEmpty || !capture.partial.isEmpty {
                    Section("Transcript") { Text(capture.lines + capture.partial).textSelection(.enabled) }
                }
            }
            .navigationTitle(mode.isVoiceNote ? "Voice note" : "Record meeting")
            .toolbar { Button("Done") { dismiss() }.disabled(locked) }
        }
        .interactiveDismissDisabled(locked)
        .confirmationDialog("Discard this iPhone’s unsaved audio?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Discard unsaved audio", role: .destructive) { dismiss() }
            Button("Cancel", role: .cancel) {}
        }
        .onAppear {
            title = mode.event?.title ?? ""
            if mode.isVoiceNote && !autoStarted && capture.phase == .idle && listener.canOpenVoiceNote {
                autoStarted = true
                Task { await capture.start(api: api, listener: listener, mode: mode, title: "") }
            }
        }
        .onDisappear { capture.disappear(api: api, listener: listener) }
    }

    private func stop(acceptPartial: Bool = false) {
        Task { await capture.finish(api: api, listener: listener, acceptPartial: acceptPartial) }
    }
}
