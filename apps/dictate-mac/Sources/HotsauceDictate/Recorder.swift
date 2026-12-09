import AudioToolbox
import AVFoundation
import CoreAudio
import DictateCore

/// The microphone, converted as it records to 16 kHz mono Int16 in memory. A new engine per
/// dictation, so a microphone plugged in since the last one is the one used, except while a
/// Bluetooth mic is kept ready (docs/PLAN-dictate-polish.md, R8): then the engine runs on for
/// `WarmMic.seconds` after a dictation, keeping only the last half second in `PreRoll`, and the
/// next dictation starts with it.
final class Recorder {
    enum RecorderError: LocalizedError {
        case noMicrophone

        var errorDescription: String? { "No microphone is available." }
    }

    /// The level (0…1) of each block as it arrives, on the main thread, while recording.
    var onLevel: ((Float) -> Void)?
    /// Each block of converted 16 kHz samples as it is ready, on the audio thread (for streaming).
    var onSamples: (([Int16]) -> Void)?

    private var engine: AVAudioEngine?
    private var resampler: StreamingResampler?
    private var samples: [Int16] = []
    /// Recording a dictation (not only kept ready).
    private var recording = false
    private var preRoll = PreRoll()
    /// The loudest block of the recording so far, counted as it arrives (not when main gets to it).
    private var peak: Float = 0
    /// The input the running engine was started on: the picked mic's UID, or nil for the default.
    private var engineInput: String?
    private var coolTimer: Timer?
    private var configObserver: NSObjectProtocol?
    private let lock = NSLock()

    var isRecording: Bool {
        lock.lock()
        defer { lock.unlock() }
        return recording
    }

    /// The mic is open between dictations (R8).
    var isWarm: Bool { engine != nil && !isRecording }

    /// The microphone picked in Settings → This Mac, by its UID; nil (or one that's unplugged)
    /// records from the Mac's default input.
    var preferredInput: () -> String? = { nil }

    /// The loudest block of the last recording, including blocks main hasn't seen yet (R11).
    var loudest: Float {
        lock.lock()
        defer { lock.unlock() }
        return peak
    }

    /// Seconds recorded so far.
    var duration: TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return TimeInterval(samples.count) / 16_000
    }

    /// Starts recording. Returns true when it started from a mic kept ready, with the half second
    /// before the press already in.
    @discardableResult
    func start() throws -> Bool {
        coolTimer?.invalidate()
        coolTimer = nil
        if engine != nil, !isRecording, engine?.isRunning == true, engineInput == preferredInput() {
            lock.lock()
            samples = preRoll.drain()
            samples.reserveCapacity(16_000 * 30)
            peak = 0
            recording = true
            // The half second before the press goes to the stream first, ahead of any live block.
            if !samples.isEmpty { onSamples?(samples) }
            lock.unlock()
            return true
        }
        shutDown()
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let choice = preferredInput()
        if let uid = choice, var device = AudioInputs.deviceID(uid: uid), let unit = input.audioUnit {
            // Before the format is read: it's the chosen device's.
            AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size))
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw RecorderError.noMicrophone }
        let resampler = StreamingResampler(inputRate: format.sampleRate)
        lock.lock()
        samples = []
        samples.reserveCapacity(16_000 * 30)
        preRoll = PreRoll()
        peak = 0
        recording = true
        lock.unlock()
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            guard let self else { return }
            let mono = Self.mono(buffer)
            let converted = resampler.process(mono)
            let level = StreamingResampler.level(mono)
            self.lock.lock()
            let recording = self.recording
            if recording {
                self.samples.append(contentsOf: converted)
                self.peak = max(self.peak, level)
                // Under the lock, so a warm start's pre-roll always reaches the stream first.
                self.onSamples?(converted)
            } else {
                // Kept ready: only the last half second, never sent anywhere.
                self.preRoll.append(converted)
            }
            self.lock.unlock()
            guard recording else { return }
            DispatchQueue.main.async { self.onLevel?(level) }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            lock.lock()
            recording = false
            lock.unlock()
            throw error
        }
        self.engine = engine
        self.resampler = resampler
        engineInput = choice
        // The mic was unplugged or changed: a warm engine is let go (a recording carries on as before).
        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            guard let self, self.isWarm else { return }
            self.shutDown()
        }
        return false
    }

    /// Stops recording and returns everything recorded. `keepWarm`: the mic stays open for
    /// `WarmMic.seconds`, ready for the next dictation (R8).
    func stop(keepWarm: Bool = false) -> [Int16] {
        guard engine != nil, isRecording else {
            if !keepWarm { shutDown() }
            return []
        }
        guard keepWarm else {
            let out = finish()
            shutDown()
            return out
        }
        lock.lock()
        recording = false
        let out = samples
        samples = []
        lock.unlock()
        coolTimer?.invalidate()
        coolTimer = Timer.scheduledTimer(withTimeInterval: WarmMic.seconds, repeats: false) { [weak self] _ in
            self?.shutDown()
        }
        return out
    }

    /// Stops and throws the recording away; the mic is let go too.
    func cancel(keepWarm: Bool = false) {
        _ = stop(keepWarm: keepWarm)
    }

    /// Closes the mic, recording or not.
    func shutDown() {
        coolTimer?.invalidate()
        coolTimer = nil
        if let configObserver { NotificationCenter.default.removeObserver(configObserver) }
        configObserver = nil
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        self.engine = nil
        resampler = nil
        engineInput = nil
        lock.lock()
        recording = false
        samples = []
        preRoll = PreRoll()
        lock.unlock()
    }

    /// The recording with the resampler's last few samples.
    private func finish() -> [Int16] {
        guard let resampler else { return [] }
        lock.lock()
        defer { lock.unlock() }
        recording = false
        let tail = resampler.finish()
        onSamples?(tail)
        samples.append(contentsOf: tail)
        let out = samples
        samples = []
        return out
    }

    /// Whether the mic dictation would use now is Bluetooth (AirPods and other headsets).
    var inputIsBluetooth: Bool {
        let device = preferredInput().flatMap(AudioInputs.deviceID(uid:)) ?? AudioInputs.defaultInput()
        guard let device else { return false }
        return AudioInputs.isBluetooth(device)
    }

    /// Whether the mic dictation would use now is the Mac's own (R13).
    var inputIsBuiltIn: Bool {
        let device = preferredInput().flatMap(AudioInputs.deviceID(uid:)) ?? AudioInputs.defaultInput()
        guard let device else { return false }
        return AudioInputs.isBuiltIn(device)
    }

    private static func mono(_ buffer: AVAudioPCMBuffer) -> [Float] {
        guard let data = buffer.floatChannelData else { return [] }
        let frames = Int(buffer.frameLength)
        let channels = Int(buffer.format.channelCount)
        if buffer.format.isInterleaved {
            let all = UnsafeBufferPointer(start: data[0], count: frames * channels)
            return (0..<frames).map { frame in
                var sum: Float = 0
                for c in 0..<channels { sum += all[frame * channels + c] }
                return sum / Float(channels)
            }
        }
        let perChannel = (0..<channels).map { Array(UnsafeBufferPointer(start: data[$0], count: frames)) }
        return StreamingResampler.downmix(perChannel)
    }
}
