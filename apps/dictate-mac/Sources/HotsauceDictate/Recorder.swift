import AVFoundation
import CoreAudio
import CoreMedia
import DictateCore

/// The microphone, converted as it records to 16 kHz mono Int16 in memory.
///
/// Opens the resolved device directly by UID on a dedicated serial control queue (never blocking
/// the main thread and never keeping a microphone open between dictations). A monotonic generation
/// guard guarantees that an immediate cancel or rapid re-press cannot allow a pending start to
/// reopen the microphone or let stale audio, errors or timers reach the next take.
///
/// Uses `AVCaptureSession` rather than `AVAudioEngine` (docs/PLAN-fast-shortcut.md, R6):
/// `AVAudioEngine` couples the input node to the system output and can fail to read a USB mic
/// (e.g. Logitech BRIO) while a Bluetooth headset (e.g. Bose) is the output.
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    enum RecorderError: LocalizedError {
        case unavailable(String)

        var errorDescription: String? {
            switch self {
            case let .unavailable(message): message
            }
        }
    }

    struct StartInfo: Sendable {
        let device: AudioDeviceInfo
        let fallbackReason: String?
    }

    /// The level (0…1) of each block as it arrives, on the main thread.
    var onLevel: ((Float) -> Void)?
    /// Each block of converted 16 kHz samples as it is ready, on the capture queue (for streaming).
    private var _onSamples: (@Sendable ([Int16]) -> Void)?
    var onSamples: (@Sendable ([Int16]) -> Void)? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _onSamples
        }
        set {
            lock.lock()
            _onSamples = newValue
            lock.unlock()
        }
    }
    /// The first PCM callback arrived from the device (even if digital silence). Main thread, once per recording.
    var onFirstBuffer: ((String) -> Void)?
    /// The first usable non-zero audio arrived (`level > WarmMic.realSoundLevel`). Main thread, once per recording.
    var onFirstUsableAudio: ((String) -> Void)?
    /// The mic failed or delivered no usable audio for `noAudioAfter` seconds. Main thread, at most once per recording.
    var onNoAudio: ((FirstSound.SilenceKind) -> Void)?
    /// Called on the control queue once `stopRunning()` has actually returned (for monotonic probe shutdown timings).
    var onShutdown: (() -> Void)?
    static let noAudioAfter: TimeInterval = 2.5

    /// The microphone picked in Settings → This Mac, by its UID; nil records from the Mac's default input.
    var preferredInput: () -> String? = { nil }

    /// Owned exclusively by `control` queue.
    private var controlSession: AVCaptureSession?
    /// `HeadsetReady.prepare` ran for the current session (control queue only).
    private var headsetPrepared = false
    private var controlObservers: [NSObjectProtocol] = []

    /// All fields below are guarded by `lock`.
    private let lock = NSLock()
    private var generation: UInt64 = 0
    private var recording = false
    private var activeOutput: AVCaptureOutput?
    private var deviceInfo: AudioDeviceInfo?
    private var resampler: StreamingResampler?
    private var samples: [Int16] = []
    private var peak: Float = 0
    private var heardBuffer = false
    private var heardUsable = false
    private var toldNoAudio = false

    /// Configures, starts and stops sessions serially off the main thread.
    private let control = DispatchQueue(label: "dev.hotsauce.dictate.mic", qos: .userInteractive)
    /// Where the audio arrives.
    private let audio = DispatchQueue(label: "dev.hotsauce.dictate.mic.audio", qos: .userInteractive)

    var isRecording: Bool {
        lock.lock()
        defer { lock.unlock() }
        return recording
    }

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

    /// Transport type of the active recording's resolved input device (no extra Core Audio scan).
    var inputTransport: AudioTransport {
        lock.lock()
        defer { lock.unlock() }
        return deviceInfo?.transport ?? .other
    }

    /// Whether the active recording's resolved input device is the Mac's built-in mic.
    var inputIsBuiltIn: Bool { inputTransport == .builtIn }

    deinit {
        let session = controlSession
        let obs = controlObservers
        obs.forEach(NotificationCenter.default.removeObserver)
        if let session { session.stopRunning() }
    }

    /// Resolves the microphone in a single Core Audio pass and starts capture off the main thread.
    /// Never falls back silently to a Bluetooth headset when an explicitly pinned mic is disconnected.
    @discardableResult
    func start(lidClosed: Bool = false) throws -> StartInfo {
        if isRecording { cancel() }
        let resolution = AudioInputs.resolveInput(preferredUID: preferredInput(), lidClosed: lidClosed)
        let info: AudioDeviceInfo
        let fallbackReason: String?
        switch resolution {
        case let .selected(device):
            info = device
            fallbackReason = nil
        case let .fallback(device, reason):
            info = device
            fallbackReason = reason
        case let .unavailable(message):
            throw RecorderError.unavailable(message)
        }

        lock.lock()
        generation &+= 1
        let gen = generation
        samples = []
        samples.reserveCapacity(16_000 * 30)
        resampler = nil
        peak = 0
        recording = true
        heardBuffer = false
        heardUsable = false
        toldNoAudio = false
        activeOutput = nil
        deviceInfo = info
        lock.unlock()

        DispatchQueue.main.asyncAfter(deadline: .now() + Self.noAudioAfter) { [weak self] in
            self?.reportNoAudio(generation: gen)
        }

        control.async { [weak self] in
            self?.startOnControl(device: info, generation: gen)
        }

        return StartInfo(device: info, fallbackReason: fallbackReason)
    }

    private func startOnControl(device info: AudioDeviceInfo, generation gen: UInt64) {
        // Stop any leftover session first so two sessions never overlap.
        teardownControlSession()
        guard isGenerationActive(gen) else { return }

        // Newer AirPods: switch to stereo call mode (or find it already held ready) before
        // AVCaptureSession opens the mic, which would otherwise pick the slow, muffled call mode.
        // Ended by teardownControlSession, which stop() always queues, whichever way this returns.
        if info.transport == .bluetooth {
            HeadsetReady.shared.prepare(inputUID: info.uid)
            headsetPrepared = true
            guard isGenerationActive(gen) else { return }
        }

        guard let captureDevice = AVCaptureDevice(uniqueID: info.uid) else {
            DispatchQueue.main.async { [weak self] in self?.reportNoAudio(generation: gen) }
            return
        }

        let session = AVCaptureSession()
        let input: AVCaptureDeviceInput
        do {
            input = try AVCaptureDeviceInput(device: captureDevice)
        } catch {
            DispatchQueue.main.async { [weak self] in self?.reportNoAudio(generation: gen) }
            return
        }
        guard session.canAddInput(input) else {
            DispatchQueue.main.async { [weak self] in self?.reportNoAudio(generation: gen) }
            return
        }
        session.addInput(input)

        let output = AVCaptureAudioDataOutput()
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsNonInterleaved: false,
        ]
        output.setSampleBufferDelegate(self, queue: audio)
        guard session.canAddOutput(output) else {
            DispatchQueue.main.async { [weak self] in self?.reportNoAudio(generation: gen) }
            return
        }
        session.addOutput(output)

        // Check again right before arming the output and calling startRunning(): a rapid cancel
        // while creating AVCaptureDeviceInput must never open the mic.
        lock.lock()
        guard recording && generation == gen else {
            lock.unlock()
            return
        }
        activeOutput = output
        lock.unlock()

        let center = NotificationCenter.default
        controlObservers = [
            AVCaptureSession.runtimeErrorNotification,
            AVCaptureSession.wasInterruptedNotification,
        ].map {
            center.addObserver(forName: $0, object: session, queue: .main) { [weak self] _ in
                self?.reportNoAudio(generation: gen)
            }
        }
        controlSession = session
        session.startRunning()

        // If stopped/cancelled while startRunning() was executing, tear down immediately so the
        // mic never remains open after release.
        if !isGenerationActive(gen) {
            teardownControlSession()
        }
    }

    private func teardownControlSession() {
        controlObservers.forEach(NotificationCenter.default.removeObserver)
        controlObservers = []
        defer {
            if headsetPrepared {
                headsetPrepared = false
                HeadsetReady.shared.dictationEnded()
            }
        }
        guard let session = controlSession else { return }
        controlSession = nil
        session.stopRunning()
        onShutdown?()
    }

    private func isGenerationActive(_ gen: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return recording && generation == gen
    }

    /// On main: tells `onNoAudio` once if `gen`'s recording is still under way with no usable audio.
    private func reportNoAudio(generation gen: UInt64) {
        lock.lock()
        let tell = recording && generation == gen && !heardUsable && !toldNoAudio
        let kind: FirstSound.SilenceKind = heardBuffer ? .digitalSilence : .deadStream
        if tell { toldNoAudio = true }
        lock.unlock()
        if tell { onNoAudio?(kind) }
    }

    /// Stops immediately, releases the microphone, and returns everything recorded.
    func stop() -> [Int16] {
        lock.lock()
        guard recording else {
            lock.unlock()
            return []
        }
        recording = false
        generation &+= 1
        activeOutput = nil
        let tail = resampler?.finish() ?? []
        resampler = nil
        _onSamples?(tail)
        samples.append(contentsOf: tail)
        let out = samples
        samples = []
        lock.unlock()

        control.async { [weak self] in
            self?.teardownControlSession()
        }
        return out
    }

    /// Stops immediately and discards the recording.
    func cancel() {
        _ = stop()
    }

    // MARK: AVCaptureAudioDataOutputSampleBufferDelegate

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let (mono, rate) = Self.mono(sampleBuffer), !mono.isEmpty else { return }
        let level = StreamingResampler.level(mono)
        lock.lock()
        guard recording, output === activeOutput else {
            lock.unlock()
            return
        }
        let gen = generation
        let resampler = self.resampler ?? StreamingResampler(inputRate: rate)
        self.resampler = resampler
        let converted = resampler.process(mono)
        samples.append(contentsOf: converted)
        peak = max(peak, level)
        // Under the lock, so the stream gets blocks in order and none after `stop`'s tail.
        _onSamples?(converted)
        let firstBuffer = !heardBuffer
        heardBuffer = true
        let firstUsable = !heardUsable && level > WarmMic.realSoundLevel
        if firstUsable { heardUsable = true }
        let name = deviceInfo?.name ?? "Microphone"
        lock.unlock()

        DispatchQueue.main.async { [weak self] in
            guard let self, self.isGenerationActive(gen) else { return }
            if firstBuffer { self.onFirstBuffer?(name) }
            if firstUsable { self.onFirstUsableAudio?(name) }
            self.onLevel?(level)
        }
    }

    /// The block as mono floats, with its sample rate: 16 kHz mono float as asked, or whatever the
    /// device gave if it didn't follow the settings (float or 16-bit, any number of channels).
    static func mono(_ sampleBuffer: CMSampleBuffer) -> ([Float], Double)? {
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mFormatID == kAudioFormatLinearPCM, format.mSampleRate > 0,
              let block = CMSampleBufferGetDataBuffer(sampleBuffer)
        else { return nil }
        let length = CMBlockBufferGetDataLength(block)
        var bytes = [UInt8](repeating: 0, count: length)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &bytes) == kCMBlockBufferNoErr else { return nil }
        let channels = max(Int(format.mChannelsPerFrame), 1)
        let isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0
        let nonInterleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0
        let values: [Float] = bytes.withUnsafeBytes { raw in
            if isFloat, format.mBitsPerChannel == 32 {
                return Array(raw.bindMemory(to: Float.self))
            }
            if !isFloat, format.mBitsPerChannel == 16 {
                return raw.bindMemory(to: Int16.self).map { Float($0) / 32_768 }
            }
            return []
        }
        guard !values.isEmpty else { return nil }
        if channels == 1 { return (values, format.mSampleRate) }
        let frames = values.count / channels
        if nonInterleaved {
            let perChannel = (0..<channels).map { c in Array(values[(c * frames)..<((c + 1) * frames)]) }
            return (StreamingResampler.downmix(perChannel), format.mSampleRate)
        }
        let mono = (0..<frames).map { frame in
            var sum: Float = 0
            for c in 0..<channels { sum += values[frame * channels + c] }
            return sum / Float(channels)
        }
        return (mono, format.mSampleRate)
    }
}
