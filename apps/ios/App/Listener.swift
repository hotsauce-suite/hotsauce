import AVFoundation
import HotsauceKit
import Observation
import UIKit

/// Holds the microphone for the keyboard (PLAN-iphone-dictation, slice 2). An iPhone keyboard
/// can't record, so this app keeps an audio session running in the background while the member
/// dictates, records when the keyboard asks, sends the recording to their server and hands the
/// text back through the App Group. It stops listening after five minutes without dictating.
@MainActor
@Observable
final class Listener {
    enum Status: Equatable {
        case off
        case ready
        case recording
        case working
    }

    private(set) var status: Status = .off
    private(set) var problem: String?
    /// The app was opened by the keyboard's mic key: say how to go back.
    var openedFromKeyboard = false
    /// Clean up or exactly as said; kept on this iPhone.
    var choice: CleanupChoice {
        didSet { UserDefaults.standard.set(choice.rawValue, forKey: "choice"); publish() }
    }

    static let idleLimit: TimeInterval = 5 * 60

    private let channel = Channel.shared()
    private let history = History(defaults: UserDefaults(suiteName: Channel.appGroup) ?? .standard)
    /// The newest dictations, newest first.
    private(set) var recent: [History.Entry] = []
    private var ticks = 0
    private(set) var starting = false
    var meetingActive = false
    var canOpenVoiceNote: Bool { !meetingActive && !starting && (status == .off || status == .ready) }
    private var recordingSince = Date()
    private let engine = AVAudioEngine()
    private let recorder = Recorder()
    private var client: TranscribeClient?
    private var bell: ChannelBell?
    private var heartbeat: Timer?
    private var handled: Channel.Command?
    private var current: String?
    private var lastUsed = Date()
    private var outcome: Channel.Outcome?
    /// Called when the server refuses the key, so the account forgets it.
    var onKeyRefused: (() -> Void)?

    init() {
        choice = UserDefaults.standard.string(forKey: "choice").flatMap(CleanupChoice.init(rawValue:)) ?? .clean
        recent = history.entries()
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:))
            guard type == .began else { return }
            MainActor.assumeIsolated { self?.stop(reason: "A call or another app took the microphone. Tap Start to listen again.") }
        }
        // Headphones plugged in or the audio system reset: the engine has stopped, and the
        // microphone's rate may have changed, so listening ends cleanly rather than recording nothing.
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.restartAfterChange() }
        }
        NotificationCenter.default.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop(reason: "The iPhone’s audio restarted. Tap Start to listen again.") }
        }
    }

    /// The tap's block, made outside the main actor: it runs on the audio thread.
    private nonisolated static func tap(_ recorder: Recorder) -> AVAudioNodeTapBlock {
        { buffer, _ in recorder.take(buffer) }
    }

    private func restartAfterChange() {
        guard status != .off else { return }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            stop(reason: "The microphone changed. Tap Start to listen again.")
            return
        }
        recorder.prepare(rate: format.sampleRate)
        input.installTap(onBus: 0, bufferSize: 2048, format: format, block: Self.tap(recorder))
        do {
            engine.prepare()
            try engine.start()
        } catch {
            stop(reason: "The microphone changed. Tap Start to listen again.")
        }
    }

    func clearHistory() {
        history.clear()
        recent = []
    }

    /// Clears the signed-in server, recent dictations and shared outcome, then stops listening.
    func forgetAccount(reason: String? = nil) {
        client = nil
        outcome = nil
        clearHistory()
        stop(reason: reason)
    }

    /// Starts listening for the keyboard. Must run while the app is in front.
    func start(server: URL, key: String) async {
        guard !meetingActive else { return }
        client = TranscribeClient(server: server, key: key)
        // The keyboard's link and the Start button can both start it at once.
        guard status == .off, !starting else { publish(); return }
        starting = true
        defer { starting = false }
        problem = nil
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "Hotsauce can’t use the microphone. Turn it on in Settings → Hotsauce → Microphone."
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker])
            try session.setActive(true)
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else {
                stop(reason: "Couldn’t start the microphone. Try again in a moment.")
                return
            }
            recorder.prepare(rate: format.sampleRate)
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 2048, format: format, block: Self.tap(recorder))
            engine.prepare()
            try engine.start()
        } catch {
            stop(reason: "Couldn’t start the microphone (\(error.localizedDescription)).")
            return
        }
        status = .ready
        lastUsed = Date()
        bell = ChannelBell(listening: ChannelBell.command) { [weak self] in
            MainActor.assumeIsolated { self?.checkCommand() }
        }
        heartbeat?.invalidate()
        heartbeat = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        publish()
        // A start the keyboard sent just before it opened the app.
        checkCommand()
    }

    /// Stops listening; the keyboard's mic key opens the app again.
    func stop(reason: String? = nil) {
        openedFromKeyboard = false
        heartbeat?.invalidate()
        heartbeat = nil
        bell = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        _ = recorder.finish()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        status = .off
        problem = reason
        current = nil
        publish()
    }

    private func tick() {
        if status == .ready, Date().timeIntervalSince(lastUsed) > Self.idleLimit {
            stop()
            return
        }
        checkCommand()
        // The level meter moves while recording; otherwise a heartbeat a second is plenty.
        ticks += 1
        if status == .recording || ticks % 6 == 0 { publish() }
    }

    private func checkCommand() {
        guard status != .off, let channel, let command = channel.command(after: handled) else { return }
        handled = command
        switch command.action {
        case .start:
            guard status == .ready else {
                outcome = Channel.Outcome(id: command.id, error: "Still writing up the last one. Try again in a moment.")
                publish()
                return
            }
            current = command.id
            recorder.begin()
            recordingSince = Date()
            status = .recording
            lastUsed = Date()
        case .stop:
            guard status == .recording, current == command.id else {
                if current != command.id {
                    outcome = Channel.Outcome(id: command.id, error: "That didn’t record. Tap the mic and try again.")
                    publish()
                }
                return
            }
            let samples = recorder.finish()
            let seconds = Date().timeIntervalSince(recordingSince)
            status = .working
            publish()
            Task { await send(samples, id: command.id, seconds: seconds) }
        case .cancel:
            guard current == command.id else { return }
            _ = recorder.finish()
            current = nil
            if status == .recording { status = .ready }
        }
        publish()
    }

    private func send(_ samples: [Int16], id: String, seconds: TimeInterval) async {
        defer {
            if status == .working { status = .ready }
            lastUsed = Date()
            publish()
        }
        // Under a third of a second is a tap, not a dictation.
        guard samples.count > 16_000 / 3, let client else {
            // A long press that heard nothing means the microphone isn't reaching the app.
            outcome = seconds > 1.5
                ? Channel.Outcome(id: id, error: "Hotsauce didn’t hear anything. Open it and try again.")
                : Channel.Outcome(id: id, text: "")
            return
        }
        let wav = WAV.encode(samples: samples)
        var attempt = 0
        while true {
            do {
                let transcript = try await client.send(wav: wav, choice: choice)
                outcome = Channel.Outcome(id: id, text: transcript.text)
                history.add(transcript.text, id: id)
                recent = history.entries()
                return
            } catch let error as TranscribeError {
                attempt += 1
                if error.canRetry, attempt < 2 { continue }
                outcome = Channel.Outcome(id: id, error: error.message)
                if error == .notConnected { onKeyRefused?() }
                return
            } catch {
                outcome = Channel.Outcome(id: id, error: TranscribeError.network.message)
                return
            }
        }
    }

    private func publish() {
        guard let channel else { return }
        let phase: Channel.Phase = switch status {
        case .off: .off
        case .ready: .ready
        case .recording: .recording
        case .working: .working
        }
        channel.publish(Channel.State(phase: phase, level: recorder.level, heartbeat: Date(), outcome: outcome, connected: client != nil, choice: choice))
        ChannelBell.ring(ChannelBell.state)
    }
}

/// The microphone's samples, taken on the audio thread and read on the main one.
private final class Recorder: @unchecked Sendable {
    private let lock = NSLock()
    private var resampler = StreamingResampler(inputRate: 48_000)
    private var samples: [Int16] = []
    private var recording = false
    private var lastLevel: Float = 0

    func prepare(rate: Double) {
        lock.withLock {
            if recording { samples += resampler.finish() }
            resampler = StreamingResampler(inputRate: rate)
        }
    }

    func begin() {
        lock.withLock {
            _ = resampler.finish()
            samples.removeAll(keepingCapacity: true)
            recording = true
        }
    }

    func finish() -> [Int16] {
        lock.withLock {
            guard recording else { return [] }
            recording = false
            samples += resampler.finish()
            defer { samples = [] }
            return samples
        }
    }

    var level: Float { lock.withLock { recording ? lastLevel : 0 } }

    func take(_ buffer: AVAudioPCMBuffer) {
        // Idle listening costs nothing but this check.
        guard lock.withLock({ recording }), let data = buffer.floatChannelData else { return }
        let frames = Int(buffer.frameLength)
        let channels = (0..<Int(buffer.format.channelCount)).map { Array(UnsafeBufferPointer(start: data[$0], count: frames)) }
        let mono = StreamingResampler.downmix(channels)
        lock.withLock {
            guard recording else { return }
            lastLevel = StreamingResampler.level(mono)
            samples += resampler.process(mono)
        }
    }
}
