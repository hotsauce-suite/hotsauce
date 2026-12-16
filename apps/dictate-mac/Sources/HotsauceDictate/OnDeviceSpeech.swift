import AVFoundation
import DictateCore
import Foundation
import Network
import Speech

/// Writes a dictation up with the Mac's own speech recognition, for when the Hotsauce server
/// can't be reached (docs/PLAN-offline.md, step A2). The audio never leaves the Mac.
enum OnDeviceSpeech {
    enum Failure: LocalizedError, Equatable {
        case notAllowed
        case noModel(language: String)
        case failed(String)

        var errorDescription: String? {
            switch self {
            case .notAllowed:
                "Dictating on this Mac needs Speech Recognition: System Settings → Privacy & Security"
            case let .noModel(language):
                "This Mac can’t write up \(language) itself yet: System Settings → Keyboard → Dictation"
            case let .failed(detail):
                "This Mac couldn’t write it up (\(detail))"
            }
        }
    }

    /// Asks for Speech Recognition the first time it's needed (A2.5); the prompt shows the
    /// app's NSSpeechRecognitionUsageDescription.
    static func authorize() async -> Bool {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: return true
        case .notDetermined:
            return await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
            }
        default: return false
        }
    }

    /// The Mac's language with an on-device model, else US English (A2.7). Only languages whose
    /// model is on this Mac count: `supportedLocales()` also lists ones that need Apple's servers.
    static func localeIdentifier() -> String? {
        let onDevice = SFSpeechRecognizer.supportedLocales()
            .filter { SFSpeechRecognizer(locale: $0)?.supportsOnDeviceRecognition == true }
            .map(\.identifier)
        return SpeechRouting.locale(preferred: Locale.preferredLanguages, onDevice: onDevice, region: Locale.current.region?.identifier)
    }

    struct Outcome: Equatable, Sendable {
        let text: String
        let engine: OfflineEngine
        let language: String?
        let fallbackReason: String?
    }

    /// The downloaded model when it's on this Mac (docs/PLAN-offline-speech-model.md R4), else, or
    /// if the model fails on this dictation, Apple's speech recognition.
    static func transcribe(_ samples: [Int16]) async throws -> Outcome {
        var fallbackReason: String?
        if let folder = await SpeechModelStore.shared.installedFolder {
            if await CohereSpeech.shared.isReady(folder) {
                let language = OfflineSpeechModel.language(preferred: Locale.preferredLanguages)
                do {
                    let text = try await withModel(samples, folder: folder)
                    return Outcome(text: text, engine: .model, language: language, fallbackReason: nil)
                } catch {
                    fallbackReason = "model_error"
                    NSLog("Hotsauce: the offline model failed (%@); using Apple's speech", String(describing: error))
                }
            } else {
                let state = await CohereSpeech.shared.loadState
                switch state {
                case .loading: fallbackReason = "model_loading"
                case .failed: fallbackReason = "model_load_failed"
                case .idle, .ready: fallbackReason = "model_not_warm"
                }
                NSLog("Hotsauce: offline model not ready (%@); using Apple's speech while warming", fallbackReason ?? "unknown")
                // Still loading (just launched, or just downloaded): this one goes to Apple's speech,
                // the next to the model.
                Task.detached(priority: .userInitiated) { await CohereSpeech.shared.warm(folder) }
            }
        }
        let text = try await withApple(samples)
        return Outcome(text: text, engine: .apple, language: localeIdentifier(), fallbackReason: fallbackReason)
    }

    /// The downloaded model (R5), with the same time limit as Apple's speech.
    static func withModel(_ samples: [Int16], folder: URL) async throws -> String {
        let timeout = SpeechRouting.onDeviceTimeout(seconds: Double(samples.count) / 16_000)
        let language = OfflineSpeechModel.language(preferred: Locale.preferredLanguages)
        // Whichever comes first; the loser is left to finish on its own (a task group would wait for it).
        let once = Once<Result<String, Error>>()
        return try await withCheckedThrowingContinuation { continuation in
            once.handler = { continuation.resume(with: $0) }
            let work = Task {
                do {
                    once.fire(.success(try await CohereSpeech.shared.transcribe(samples, folder: folder, language: language)))
                } catch {
                    once.fire(.failure(error))
                }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                work.cancel()
                once.fire(.failure(Failure.failed("it took too long")))
            }
        }
    }

    /// Apple's on-device speech recognition (docs/PLAN-offline.md A2).
    static func withApple(_ samples: [Int16]) async throws -> String {
        guard await authorize() else { throw Failure.notAllowed }
        guard let id = localeIdentifier(), let recognizer = SFSpeechRecognizer(locale: Locale(identifier: id)) else {
            let mine = Locale.preferredLanguages.first ?? "en-US"
            throw Failure.noModel(language: Locale.current.localizedString(forIdentifier: mine) ?? mine)
        }
        let timeout = SpeechRouting.onDeviceTimeout(seconds: Double(samples.count) / 16_000)

        let request = SFSpeechAudioBufferRecognitionRequest()
        // Never Apple's servers either (A2.6).
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.addsPunctuation = true
        guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(max(samples.count, 1)))
        else { throw Failure.failed("audio format") }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        if let channel = buffer.floatChannelData?[0] {
            for (i, sample) in samples.enumerated() { channel[i] = Float(sample) / 32_768 }
        }
        request.append(buffer)
        request.endAudio()

        let once = Once<Result<String, Error>>()
        return try await withCheckedThrowingContinuation { continuation in
            once.handler = { continuation.resume(with: $0) }
            let task = recognizer.recognitionTask(with: request) { result, error in
                if let result, result.isFinal {
                    once.fire(.success(result.bestTranscription.formattedString))
                } else if let error {
                    once.fire(nothingHeard(error) ? .success("") : .failure(Failure.failed(error.localizedDescription)))
                }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                // Holds the recognizer until the task can't need it: the task doesn't keep it.
                withExtendedLifetime(recognizer) { task.cancel() }
                once.fire(.failure(Failure.failed("it took too long")))
            }
        }
    }

    /// "No speech detected" is an empty dictation, not an error.
    private static func nothingHeard(_ error: Error) -> Bool {
        let error = error as NSError
        return error.domain == "kAFAssistantErrorDomain" && error.code == 1110
    }
}

/// Streams live PCM16 samples into Apple's on-device recognizer for real-time captions while
/// recording offline / "On this Mac only" (docs/PLAN-live-dictation.md). Starts off the main
/// thread after the microphone opens so it never delays hotkey capture, and runs only if Speech
/// Recognition is already authorized so it never interrupts recording with a permission prompt.
final class LiveAppleSpeech: @unchecked Sendable {
    /// Thread-safe handle allowing `recorder.onSamples` to forward audio as soon as the recognizer
    /// finishes initializing off the main thread, and cancelling cleanly if stopped early.
    final class Holder: @unchecked Sendable {
        private let lock = NSLock()
        private var speech: LiveAppleSpeech?
        private var stopped = false

        func start(onPartial: @escaping @Sendable (String) -> Void) {
            Task.detached(priority: .userInitiated) { [weak self] in
                guard let self else { return }
                let created = LiveAppleSpeech(onPartial: onPartial)
                var cancelCreated = false
                self.lock.lock()
                if self.stopped {
                    cancelCreated = true
                } else {
                    self.speech = created
                }
                self.lock.unlock()
                if cancelCreated { created?.stop() }
            }
        }

        func append(_ samples: [Int16]) {
            lock.lock()
            let current = stopped ? nil : speech
            lock.unlock()
            current?.append(samples)
        }

        func stop() {
            lock.lock()
            stopped = true
            let current = speech
            speech = nil
            lock.unlock()
            current?.stop()
        }
    }

    private let lock = NSLock()
    private let format: AVAudioFormat
    private let recognizer: SFSpeechRecognizer
    private let request: SFSpeechAudioBufferRecognitionRequest
    private var task: SFSpeechRecognitionTask?
    private var stopped = false

    init?(onPartial: @escaping @Sendable (String) -> Void) {
        guard SFSpeechRecognizer.authorizationStatus() == .authorized,
              let id = OnDeviceSpeech.localeIdentifier(),
              let recognizer = SFSpeechRecognizer(locale: Locale(identifier: id)),
              recognizer.supportsOnDeviceRecognition,
              let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)
        else { return nil }
        self.format = format
        self.recognizer = recognizer
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        req.addsPunctuation = true
        self.request = req
        self.task = recognizer.recognitionTask(with: req) { [weak self] result, _ in
            guard let self, !self.isStopped, let result else { return }
            let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { onPartial(text) }
        }
    }

    private var isStopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }

    func append(_ samples: [Int16]) {
        guard !samples.isEmpty else { return }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        if let channel = buffer.floatChannelData?[0] {
            for (i, sample) in samples.enumerated() { channel[i] = Float(sample) / 32_768 }
        }
        lock.lock()
        if !stopped { request.append(buffer) }
        lock.unlock()
    }

    func stop() {
        lock.lock()
        let already = stopped
        stopped = true
        let active = task
        task = nil
        if !already { request.endAudio() }
        lock.unlock()
        guard !already else { return }
        active?.cancel()
    }
}

/// Resumes a continuation once, whichever callback comes first.
private final class Once<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    var handler: (Value) -> Void = { _ in }

    func fire(_ value: Value) {
        lock.lock()
        let first = !done
        done = true
        lock.unlock()
        if first { handler(value) }
    }
}

/// Whether the Mac has a network at all (A2.1); a closed laptop lid or Wi-Fi off shows here at
/// once, with no request that has to time out.
final class NetworkWatch: @unchecked Sendable {
    static let shared = NetworkWatch()
    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    private var up = true

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            self.lock.lock()
            self.up = path.status == .satisfied
            self.lock.unlock()
        }
        monitor.start(queue: DispatchQueue(label: "dev.hotsauce.dictate.network"))
    }

    var isUp: Bool {
        lock.lock()
        defer { lock.unlock() }
        return up
    }
}

/// `HotsauceDictate --on-device-file <16 kHz mono 16-bit WAV> --out <file>`: writes the file up
/// with on-device speech, exactly as an offline dictation is, and saves the outcome as JSON.
/// Opened through Launch Services (`open -a Hotsauce --args …`), so the Speech Recognition
/// permission is the app's own.
enum OnDeviceProbe {
    static func run(arguments: [String]) -> Int32 {
        func value(_ flag: String) -> String? {
            arguments.firstIndex(of: flag).flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
        }
        guard let path = value("--on-device-file"), let out = value("--out"),
              let data = FileManager.default.contents(atPath: path),
              let samples = pcm16Samples(fromWAV: data)
        else { return 1 }
        _ = NetworkWatch.shared
        RunLoop.current.run(until: Date().addingTimeInterval(0.5)) // the first network answer
        // `--engine apple|model` and `--model-dir` (docs/PLAN-offline-speech-model.md R9): the same
        // clip through either engine; without them, exactly as an offline dictation goes.
        let engine = value("--engine")
        let modelDir = value("--model-dir").map { URL(fileURLWithPath: $0, isDirectory: true) }
        var report: [String: Any] = ["network": NetworkWatch.shared.isUp, "locale": OnDeviceSpeech.localeIdentifier() ?? NSNull(), "engine": engine ?? "auto"]
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            let started = Date()
            do {
                let installedFolder = await SpeechModelStore.shared.installedFolder
                switch OfflineSpeechModel.probePlan(engine: engine, modelDir: modelDir, installedFolder: installedFolder) {
                case .apple:
                    report["text"] = try await OnDeviceSpeech.withApple(samples)
                case .missingModelDir:
                    throw OnDeviceSpeech.Failure.failed("--model-dir is needed with --engine model")
                case let .model(folder):
                    // Loaded first, as the app does at launch, so `ms` is the write-up alone.
                    let loading = Date()
                    await CohereSpeech.shared.warm(folder)
                    report["loadMs"] = Int(Date().timeIntervalSince(loading) * 1000)
                    let writing = Date()
                    report["text"] = try await OnDeviceSpeech.withModel(samples, folder: folder)
                    report["ms"] = Int(Date().timeIntervalSince(writing) * 1000)
                case let .auto(warmFolder):
                    if let warmFolder {
                        // Warm first, as `AppDelegate.warmOfflineModel()` does after launch, so
                        // `ms` measures inference rather than cold model load or `model_not_warm` fallback.
                        let loading = Date()
                        await CohereSpeech.shared.warm(warmFolder)
                        report["loadMs"] = Int(Date().timeIntervalSince(loading) * 1000)
                    }
                    let writing = Date()
                    let outcome = try await OnDeviceSpeech.transcribe(samples)
                    report["ms"] = Int(Date().timeIntervalSince(writing) * 1000)
                    report["text"] = outcome.text
                    report["actualEngine"] = outcome.engine.rawValue
                    if let reason = outcome.fallbackReason { report["fallbackReason"] = reason }
                }
            } catch {
                report["error"] = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
            if report["ms"] == nil { report["ms"] = Int(Date().timeIntervalSince(started) * 1000) }
            done.signal()
        }
        while done.wait(timeout: .now() + 0.05) == .timedOut {
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        let json = (try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])) ?? Data()
        FileManager.default.createFile(atPath: out, contents: json)
        return report["error"] == nil ? 0 : 1
    }

    /// The samples of a PCM16 WAV (its "data" chunk).
    static func pcm16Samples(fromWAV data: Data) -> [Int16]? {
        let bytes = [UInt8](data)
        var offset = 12
        while offset + 8 <= bytes.count {
            let id = String(bytes: bytes[offset..<offset + 4], encoding: .ascii)
            let size = Int(bytes[offset + 4]) | Int(bytes[offset + 5]) << 8 | Int(bytes[offset + 6]) << 16 | Int(bytes[offset + 7]) << 24
            let start = offset + 8
            if id == "data" {
                let end = min(bytes.count, start + size)
                return stride(from: start, to: end - 1, by: 2).map { Int16(bitPattern: UInt16(bytes[$0]) | UInt16(bytes[$0 + 1]) << 8) }
            }
            offset = start + size + (size & 1)
        }
        return nil
    }
}
