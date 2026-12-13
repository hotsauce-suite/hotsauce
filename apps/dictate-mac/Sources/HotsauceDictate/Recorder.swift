import AVFoundation
import CoreAudio
import CoreMedia
import DictateCore

/// The microphone, converted as it records to 16 kHz mono Int16 in memory. A new capture session
/// per dictation, so a microphone plugged in since the last one is the one used.
///
/// With a Bluetooth mic, the session keeps running for `WarmMic.seconds` after a dictation, and
/// the last half second it heard seeds the next one (docs/PLAN-dictate-polish.md, R8).
///
/// AVCaptureSession, not AVAudioEngine (docs/PLAN-fast-shortcut.md, R6): the engine pairs the mic
/// with the Mac's sound output, and while a Bluetooth headset is that output (16 kHz call mode) it
/// got no audio at all from any other mic (a Logitech BRIO, the MacBook's own), measured Dec 9.
/// Capture gets every mic, first audio in 140 to 250 ms. Starting and stopping happen on a queue
/// of their own, so the main thread never waits for the device.
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    enum RecorderError: LocalizedError {
        case noMicrophone

        var errorDescription: String? { "No microphone is available." }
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
    /// The mic is on: the recording's first block arrived (it may still be quiet), with the name
    /// of the mic that sent it. On the main thread, once per recording.
    var onFirstAudio: ((String) -> Void)?
    /// The mic failed or sent nothing for `noAudioAfter` seconds: on the main thread, at most once
    /// per recording. Capture reports failures by notification, never by throwing.
    var onNoAudio: (() -> Void)?
    static let noAudioAfter: TimeInterval = 2.5

    /// The microphone picked in Settings → This Mac, by its UID; nil (or one that's unplugged)
    /// records from the Mac's default input.
    var preferredInput: () -> String? = { nil }

    private var session: AVCaptureSession?
    /// A session kept running between dictations (R8), with the mic it was started on.
    private var kept: AVCaptureSession?
    /// The unique ID of the mic the current (or kept) session actually reads.
    private var sessionDevice: String?
    private var coolTimer: Timer?
    private var keptObservers: [NSObjectProtocol] = []
    /// Kept ready: only the last half second, never sent anywhere unless a dictation starts.
    private var preRoll = PreRoll()
    /// The loudest block of the recording, counted as it arrives (not when main gets to it).
    private var peak: Float = 0
    /// Made at the first block, from the rate the device actually delivers.
    private var resampler: StreamingResampler?
    private var samples: [Int16] = []
    private var recording = false
    private var heardFirst = false
    private var toldNoAudio = false
    /// The output of the recording now under way: blocks from a session still stopping are dropped.
    private var activeOutput: AVCaptureOutput?
    private var deviceName = "Microphone"
    private var observers: [NSObjectProtocol] = []
    private let lock = NSLock()
    /// Starts and stops the session, in order, off the main thread.
    private let control = DispatchQueue(label: "dev.hotsauce.dictate.mic", qos: .userInteractive)
    /// Where the audio arrives.
    private let audio = DispatchQueue(label: "dev.hotsauce.dictate.mic.audio", qos: .userInteractive)

    var isRecording: Bool { session != nil }

    deinit {
        coolTimer?.invalidate()
        observers.forEach(NotificationCenter.default.removeObserver)
        keptObservers.forEach(NotificationCenter.default.removeObserver)
    }

    /// The mic is open between dictations (R8).
    var isWarm: Bool { kept != nil }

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

    /// The mic dictation would use now: the picked one if it's plugged in, else the default.
    static func device(uid: String?) -> AVCaptureDevice? {
        if let uid, let picked = AVCaptureDevice(uniqueID: uid) { return picked }
        return AVCaptureDevice.default(for: .audio)
    }

    /// Starts recording. Returns true when it started from a mic kept ready, with the half second
    /// before the press already in.
    @discardableResult
    func start() throws -> Bool {
        // A recording still under way is thrown away; a mic kept ready stays for the check below.
        if session != nil { cancel() }
        coolTimer?.invalidate()
        coolTimer = nil
        let choice = preferredInput()
        // Reused only for the very mic it would open now: with "Mac default", a new default since
        // the last dictation means a new session.
        if let kept, kept.isRunning, let device = sessionDevice, device == Self.device(uid: choice)?.uniqueID {
            self.kept = nil
            keptObservers.forEach(NotificationCenter.default.removeObserver)
            keptObservers = []
            lock.lock()
            samples = preRoll.drain()
            samples.reserveCapacity(16_000 * 30)
            peak = 0
            recording = true
            heardFirst = true
            toldNoAudio = false
            // The half second before the press goes to the stream first, ahead of any live block.
            if !samples.isEmpty { _onSamples?(samples) }
            let name = deviceName
            let output = activeOutput
            lock.unlock()
            session = kept
            if let output { watch(kept, output) }
            DispatchQueue.main.async { [weak self] in self?.onFirstAudio?(name) }
            return true
        }
        shutDown()
        guard let device = Self.device(uid: preferredInput()) else { throw RecorderError.noMicrophone }
        let session = AVCaptureSession()
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw RecorderError.noMicrophone }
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
        guard session.canAddOutput(output) else { throw RecorderError.noMicrophone }
        session.addOutput(output)
        lock.lock()
        samples = []
        samples.reserveCapacity(16_000 * 30)
        resampler = nil
        preRoll = PreRoll()
        peak = 0
        recording = true
        heardFirst = false
        toldNoAudio = false
        activeOutput = output
        deviceName = device.localizedName
        lock.unlock()
        self.session = session
        sessionDevice = device.uniqueID
        watch(session, output)
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.noAudioAfter) { [weak self] in self?.reportNoAudio(output) }
        control.async { session.startRunning() }
        return false
    }

    /// A recording's session failed or was interrupted: said once, like a silent mic.
    private func watch(_ session: AVCaptureSession, _ output: AVCaptureOutput) {
        let center = NotificationCenter.default
        observers = [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification].map {
            center.addObserver(forName: $0, object: session, queue: .main) { [weak self] _ in self?.reportNoAudio(output) }
        }
    }

    /// On main: tells `onNoAudio` once, if `output`'s recording is still under way and silent.
    private func reportNoAudio(_ output: AVCaptureOutput) {
        lock.lock()
        let tell = recording && activeOutput === output && !heardFirst && !toldNoAudio
        if tell { toldNoAudio = true }
        lock.unlock()
        if tell { onNoAudio?() }
    }

    /// Stops and returns everything recorded. `keepWarm`: the mic stays open for `WarmMic.seconds`,
    /// ready for the next dictation (R8).
    func stop(keepWarm: Bool = false) -> [Int16] {
        guard let session else {
            if !keepWarm { shutDown() }
            return []
        }
        self.session = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        if keepWarm {
            lock.lock()
            recording = false
            preRoll = PreRoll()
            let out = samples
            samples = []
            lock.unlock()
            keep(session)
            return out
        }
        control.async { session.stopRunning() }
        lock.lock()
        defer { lock.unlock() }
        recording = false
        activeOutput = nil
        let tail = resampler?.finish() ?? []
        resampler = nil
        _onSamples?(tail)
        samples.append(contentsOf: tail)
        let out = samples
        samples = []
        return out
    }

    /// Stops and throws the recording away.
    func cancel(keepWarm: Bool = false) {
        _ = stop(keepWarm: keepWarm)
    }

    /// Keeps `session` running between dictations; the next half second fills the pre-roll.
    private func keep(_ session: AVCaptureSession) {
        kept = session
        let center = NotificationCenter.default
        // The mic failed or was unplugged: it's let go (a recording reports it as before).
        keptObservers = [
            center.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] _ in self?.shutDown() },
            center.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: session, queue: .main) { [weak self] _ in self?.shutDown() },
            center.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: nil, queue: .main) { [weak self] _ in self?.shutDown() },
        ]
        coolTimer?.invalidate()
        coolTimer = Timer.scheduledTimer(withTimeInterval: WarmMic.seconds, repeats: false) { [weak self] _ in
            self?.shutDown()
        }
    }

    /// Closes a mic kept ready. A recording carries on.
    func shutDown() {
        coolTimer?.invalidate()
        coolTimer = nil
        keptObservers.forEach(NotificationCenter.default.removeObserver)
        keptObservers = []
        guard let kept else { return }
        self.kept = nil
        control.async { kept.stopRunning() }
        lock.lock()
        if !recording {
            activeOutput = nil
            resampler = nil
        }
        preRoll = PreRoll()
        lock.unlock()
    }

    /// The mic dictation would use now, as CoreAudio knows it.
    private var inputDevice: AudioDeviceID? {
        Self.device(uid: preferredInput()).flatMap { AudioInputs.deviceID(uid: $0.uniqueID) }
            ?? AudioInputs.defaultInput()
    }

    /// Whether the mic this recording reads is Bluetooth: it decides whether it's kept ready.
    var recordingIsBluetooth: Bool {
        sessionDevice.flatMap(AudioInputs.deviceID(uid:)).map(AudioInputs.isBluetooth) ?? false
    }

    /// Whether the mic dictation would use now is the Mac's own (R13).
    var inputIsBuiltIn: Bool { inputDevice.map(AudioInputs.isBuiltIn) ?? false }

    // MARK: AVCaptureAudioDataOutputSampleBufferDelegate

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let (mono, rate) = Self.mono(sampleBuffer), !mono.isEmpty else { return }
        let level = StreamingResampler.level(mono)
        lock.lock()
        guard output === activeOutput else {
            lock.unlock()
            return
        }
        let resampler = self.resampler ?? StreamingResampler(inputRate: rate)
        self.resampler = resampler
        let converted = resampler.process(mono)
        guard recording else {
            // Kept ready (R8): only the last half second.
            preRoll.append(converted)
            lock.unlock()
            return
        }
        samples.append(contentsOf: converted)
        peak = max(peak, level)
        // Under the lock, so the stream gets blocks in order and none after `stop`'s tail.
        _onSamples?(converted)
        let first = !heardFirst
        heardFirst = true
        let name = deviceName
        lock.unlock()
        DispatchQueue.main.async { [weak self] in
            if first { self?.onFirstAudio?(name) }
            self?.onLevel?(level)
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
