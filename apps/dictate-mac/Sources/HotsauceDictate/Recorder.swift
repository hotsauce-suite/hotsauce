import AppKit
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
    /// The mic is a webcam's and was silent, so its camera is being turned on (docs/PLAN-webcam-mic-wake.md). Main thread.
    var onWakingCamera: (() -> Void)?
    /// The mic is a sleeping webcam's, but the app may not use the camera to wake it. Main thread.
    var onCameraBlocked: (() -> Void)?
    static let noAudioAfter: TimeInterval = 2.5

    /// The microphone picked in Settings → This Mac, by its UID; nil records from the Mac's default input.
    var preferredInput: () -> String? = { nil }
    var priorityInputs: () -> [String] = { [] }

    private func resolvedPriorityUIDs() -> [String] {
        let list = priorityInputs().filter { !$0.isEmpty }
        if !list.isEmpty { return list }
        if let single = preferredInput(), !single.isEmpty { return [single] }
        return []
    }

    /// Owned exclusively by `control` queue.
    private var controlSession: AVCaptureSession?
    /// `HeadsetReady.prepare` ran for the current session (control queue only).
    private var headsetPrepared = false
    private var controlObservers: [NSObjectProtocol] = []
    /// The webcam's camera, running only to wake its microphone; no picture is kept. Owned by `control`.
    private var wakeSession: AVCaptureSession?
    private let frameSink = FrameSink()

    /// All fields below are guarded by `lock`.
    private let lock = NSLock()
    private var generation: UInt64 = 0
    private var recording = false
    private var paused = false
    private var activeOutput: AVCaptureOutput?
    private var deviceInfo: AudioDeviceInfo?
    private var resampler: StreamingResampler?
    private var samples: [Int16] = []
    private var peak: Float = 0
    private var heardBuffer = false
    private var heardUsable = false
    private var toldNoAudio = false
    /// Only an unambiguous match may be turned on without asking the member.
    private var wakeCameras: [WebcamMic.Camera] = []
    /// While waking the camera (or waiting on the Camera prompt), "no audio" waits until this
    /// system uptime.
    private var wakeUntil: TimeInterval?
    /// This take turned the camera on.
    private var woke = false
    /// This take already asked for the camera (turned it on, asked permission, or was refused).
    private var wakeTried = false
    /// When the current take started (system uptime), so a failed early wake doesn't report no-audio early.
    private var takeStart: TimeInterval = 0

    /// Configures, starts and stops sessions serially off the main thread.
    private let control = DispatchQueue(label: "dev.hotsauce.dictate.mic", qos: .userInteractive)
    /// Where the audio arrives.
    private let audio = DispatchQueue(label: "dev.hotsauce.dictate.mic.audio", qos: .userInteractive)

    var isRecording: Bool {
        lock.lock()
        defer { lock.unlock() }
        return recording
    }

    var isPaused: Bool {
        lock.lock()
        defer { lock.unlock() }
        return paused
    }

    /// True while either actively capturing or paused mid-take with buffered audio.
    var isActive: Bool {
        lock.lock()
        defer { lock.unlock() }
        return recording || paused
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
        let wake = wakeSession
        let session = controlSession
        let obs = controlObservers
        obs.forEach(NotificationCenter.default.removeObserver)
        if let wake { wake.stopRunning() }
        if let session { session.stopRunning() }
    }

    /// Resolves the microphone in a single Core Audio pass and starts capture off the main thread.
    /// Never falls back silently to a Bluetooth headset when an explicitly pinned mic is disconnected.
    @discardableResult
    func start(lidClosed: Bool = false) throws -> StartInfo {
        if isActive { cancel() }
        let resolution = AudioInputs.resolveInput(priorityUIDs: resolvedPriorityUIDs(), lidClosed: lidClosed)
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

        let now = ProcessInfo.processInfo.systemUptime
        lock.lock()
        generation &+= 1
        let gen = generation
        samples = []
        samples.reserveCapacity(16_000 * 30)
        resampler = nil
        peak = 0
        recording = true
        paused = false
        heardBuffer = false
        heardUsable = false
        toldNoAudio = false
        wakeCameras = []
        wakeUntil = nil
        woke = false
        wakeTried = false
        takeStart = now
        activeOutput = nil
        deviceInfo = info
        lock.unlock()

        DispatchQueue.main.asyncAfter(deadline: .now() + Self.noAudioAfter) { [weak self] in
            self?.reportNoAudio(generation: gen, allowWake: true)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + WebcamMic.wakeAfter) { [weak self] in
            self?.wakeIfSilent(generation: gen, atNoAudioTimeout: false)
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

        // Is this mic a webcam's? Looked up first (a quick list), so the silence check has it.
        let candidates = WebcamMic.candidates(
            forMic: info.name, uid: info.uid, transport: info.transport, cameras: Self.externalCameras()
        )
        lock.lock()
        if generation == gen { wakeCameras = candidates }
        lock.unlock()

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
            return
        }
        // A webcam that needed its camera on before gets it at once, so the first words count.
        if candidates.count == 1, WebcamMic.needsWake(info.uid),
           AVCaptureDevice.authorizationStatus(for: .video) == .authorized {
            lock.lock()
            let ready = recording && generation == gen && !wakeTried && !heardUsable
            if ready { wakeTried = true }
            lock.unlock()
            if ready { startWake(candidates[0], generation: gen, announce: false) }
        }
    }

    /// The cameras plugged into the Mac (not the built-in one), for matching to the mic.
    private static func externalCameras() -> [WebcamMic.Camera] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.external], mediaType: .video, position: .unspecified)
            .devices.map { WebcamMic.Camera(id: $0.uniqueID, name: $0.localizedName) }
    }

    /// On main: if the mic has given nothing usable yet and it is a webcam's, turns the camera on
    /// (asking for Camera permission the first time). Once per take.
    private func wakeIfSilent(generation gen: UInt64, atNoAudioTimeout: Bool) {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        lock.lock()
        let ok = recording
            && generation == gen
            && !wakeTried
            && WebcamMic.shouldWake(
                sessionArmed: activeOutput != nil,
                heardBuffer: heardBuffer,
                heardUsable: heardUsable,
                atNoAudioTimeout: atNoAudioTimeout
            )
        guard ok, !wakeCameras.isEmpty else {
            lock.unlock()
            return
        }
        wakeTried = true
        let options = wakeCameras
        if options.count > 1 && (status == .authorized || status == .notDetermined) {
            wakeUntil = ProcessInfo.processInfo.systemUptime + WebcamMic.permissionGrace
            lock.unlock()
            let choice = MainActor.assumeIsolated { chooseCamera(options, generation: gen) }
            guard let chosen = choice else { return wakeFailed(generation: gen) }
            lock.lock()
            guard recording, generation == gen, !heardUsable else {
                lock.unlock()
                return
            }
            wakeCameras = [chosen]
        }
        let camera = wakeCameras[0]
        let now = ProcessInfo.processInfo.systemUptime
        switch status {
        case .authorized: wakeUntil = now + WebcamMic.wakeGrace
        // The member is answering macOS's Camera prompt; don't pile "no audio" on top of it.
        case .notDetermined: wakeUntil = now + WebcamMic.permissionGrace
        default: wakeUntil = nil
        }
        lock.unlock()
        switch status {
        case .authorized:
            control.async { [weak self] in self?.startWake(camera, generation: gen, announce: true) }
        case .notDetermined:
            // If the prompt is left unanswered, still report no audio once the grace window expires.
            DispatchQueue.main.asyncAfter(deadline: .now() + WebcamMic.permissionGrace) { [weak self] in
                self?.reportNoAudio(generation: gen, allowWake: false)
            }
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.isGenerationActive(gen) else { return }
                    guard granted else { return self.wakeFailed(generation: gen) }
                    self.control.async { [weak self] in self?.startWake(camera, generation: gen, announce: true) }
                }
            }
        default:
            onCameraBlocked?()
        }
    }

    /// On main, outside the audio lock. Cancel is the default so Return can't start a camera.
    @MainActor private func chooseCamera(_ options: [WebcamMic.Camera], generation gen: UInt64) -> WebcamMic.Camera? {
        let alert = NSAlert()
        alert.messageText = "Which webcam should wake this microphone?"
        alert.informativeText = "These cameras match the silent microphone. The camera runs only during dictation. No picture is saved. If you’re unsure, cancel and unplug the other camera."
        alert.addButton(withTitle: "Cancel")
        for camera in options { alert.addButton(withTitle: "\(camera.name) (\(camera.id))") }
        // A released key, a resumed take or a mic that starts hearing makes the prompt obsolete.
        let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self, weak alert] _ in
            MainActor.assumeIsolated {
                guard let self, let alert, NSApp.modalWindow === alert.window else { return }
                self.lock.lock()
                let waiting = self.recording && self.generation == gen && !self.heardUsable
                    && WebcamMic.isWaking(now: ProcessInfo.processInfo.systemUptime, wakeUntil: self.wakeUntil)
                self.lock.unlock()
                if !waiting { NSApp.abortModal() }
            }
        }
        RunLoop.main.add(timer, forMode: .modalPanel)
        defer { timer.invalidate() }
        let index = alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue - 1
        return options.indices.contains(index) ? options[index] : nil
    }

    /// The camera couldn't be turned on: stop holding back "no audio", and report immediately only
    /// if the normal `noAudioAfter` window has already elapsed.
    private func wakeFailed(generation gen: UInt64) {
        let now = ProcessInfo.processInfo.systemUptime
        lock.lock()
        let reportNow: Bool
        if generation == gen {
            wakeUntil = nil
            reportNow = WebcamMic.shouldReportAfterWakeFailure(now: now, takeStart: takeStart, noAudioAfter: Self.noAudioAfter)
        } else {
            reportNow = false
        }
        lock.unlock()
        if reportNow {
            DispatchQueue.main.async { [weak self] in self?.reportNoAudio(generation: gen, allowWake: false) }
        }
    }

    /// On `control`: turns the webcam's camera on for the rest of the take, so its microphone
    /// wakes. Frames are dropped as they arrive; nothing is shown, kept or sent. `announce` says
    /// so in the overlay (it woke because the mic was silent, not because it was remembered).
    private func startWake(_ camera: WebcamMic.Camera, generation gen: UInt64, announce: Bool) {
        guard isGenerationActive(gen), wakeSession == nil else { return }
        guard let device = AVCaptureDevice(uniqueID: camera.id),
              let input = try? AVCaptureDeviceInput(device: device)
        else { return wakeFailed(generation: gen) }
        let session = AVCaptureSession()
        session.beginConfiguration()
        if session.canSetSessionPreset(.low) { session.sessionPreset = .low }
        guard session.canAddInput(input) else {
            session.commitConfiguration()
            return wakeFailed(generation: gen)
        }
        session.addInput(input)
        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(frameSink, queue: frameSink.queue)
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            return wakeFailed(generation: gen)
        }
        session.addOutput(output)
        session.commitConfiguration()

        lock.lock()
        guard recording, generation == gen else {
            lock.unlock()
            return
        }
        woke = true
        wakeUntil = ProcessInfo.processInfo.systemUptime + WebcamMic.wakeGrace
        let alreadyHearing = heardUsable
        lock.unlock()

        wakeSession = session
        session.startRunning()
        if !isGenerationActive(gen) {
            teardownControlSession()
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isGenerationActive(gen), !alreadyHearing else { return }
            if announce { self.onWakingCamera?() }
            // Give the camera time to wake (a gimbal turning up) before saying the mic gives nothing.
            DispatchQueue.main.asyncAfter(deadline: .now() + WebcamMic.wakeGrace) { [weak self] in
                self?.reportNoAudio(generation: gen, allowWake: false)
            }
        }
    }

    private func teardownControlSession() {
        if let wake = wakeSession {
            wakeSession = nil
            wake.stopRunning()
        }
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
    /// When `allowWake` is true (the `noAudioAfter` timer, not an error/interruption path), a silent
    /// or dead-stream webcam mic gets its camera turned on first, and the camera time to wake.
    private func reportNoAudio(generation gen: UInt64, allowWake: Bool = false) {
        if allowWake { wakeIfSilent(generation: gen, atNoAudioTimeout: true) }
        lock.lock()
        let waking = WebcamMic.isWaking(now: ProcessInfo.processInfo.systemUptime, wakeUntil: wakeUntil)
        let tell = recording && generation == gen && !heardUsable && !toldNoAudio && !waking
        let kind: FirstSound.SilenceKind = heardBuffer ? .digitalSilence : .deadStream
        if tell { toldNoAudio = true }
        lock.unlock()
        if tell { onNoAudio?(kind) }
    }

    /// Releases the microphone hardware immediately while preserving all buffered samples and peak level
    /// so the dictation can resume seamlessly (docs/PLAN-dictate-pause-resume.md, R2).
    func pause() {
        lock.lock()
        guard recording, !paused else {
            lock.unlock()
            return
        }
        recording = false
        paused = true
        generation &+= 1
        activeOutput = nil
        let tail = resampler?.finish() ?? []
        resampler = nil
        if !tail.isEmpty {
            _onSamples?(tail)
            samples.append(contentsOf: tail)
        }
        lock.unlock()

        control.async { [weak self] in
            self?.teardownControlSession()
        }
    }

    /// Re-opens the microphone after `pause()` and continues appending to the buffered recording.
    @discardableResult
    func resume(lidClosed: Bool = false) throws -> StartInfo {
        let resolution = AudioInputs.resolveInput(priorityUIDs: resolvedPriorityUIDs(), lidClosed: lidClosed)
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

        let now = ProcessInfo.processInfo.systemUptime
        lock.lock()
        guard paused else {
            lock.unlock()
            throw RecorderError.unavailable("Dictation is not paused")
        }
        generation &+= 1
        let gen = generation
        paused = false
        recording = true
        resampler = nil
        heardBuffer = false
        heardUsable = false
        toldNoAudio = false
        wakeCameras = []
        wakeUntil = nil
        woke = false
        wakeTried = false
        takeStart = now
        activeOutput = nil
        deviceInfo = info
        lock.unlock()

        DispatchQueue.main.asyncAfter(deadline: .now() + Self.noAudioAfter) { [weak self] in
            self?.reportNoAudio(generation: gen, allowWake: true)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + WebcamMic.wakeAfter) { [weak self] in
            self?.wakeIfSilent(generation: gen, atNoAudioTimeout: false)
        }

        control.async { [weak self] in
            self?.startOnControl(device: info, generation: gen)
        }

        return StartInfo(device: info, fallbackReason: fallbackReason)
    }

    /// Stops immediately, releases the microphone, and returns everything recorded.
    func stop() -> [Int16] {
        lock.lock()
        guard recording || paused else {
            lock.unlock()
            return []
        }
        recording = false
        paused = false
        generation &+= 1
        activeOutput = nil
        let tail = resampler?.finish() ?? []
        resampler = nil
        if !tail.isEmpty {
            _onSamples?(tail)
            samples.append(contentsOf: tail)
        }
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
        // Sound only after the camera came on: next time, turn it on at once.
        let rememberUID = firstUsable && woke ? deviceInfo?.uid : nil
        lock.unlock()
        if let rememberUID { WebcamMic.remember(rememberUID) }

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

/// Takes a waking webcam's frames and drops them: the camera runs only so its microphone hears.
private final class FrameSink: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let queue = DispatchQueue(label: "dev.hotsauce.dictate.mic.camera", qos: .utility)

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {}
}
