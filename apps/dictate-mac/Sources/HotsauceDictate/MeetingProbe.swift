import DictateCore
import Foundation

/// `HotsauceDictate --meeting-audio-probe [seconds]`: records "Any app on this Mac" for a few
/// seconds and prints, per track, how many 100 ms frames arrived and their loudest sample, as
/// JSON. For checking the mic and the process tap on a real Mac (play a sound meanwhile).
///
/// `--dictation-mic` instead runs Dictate's own recorder with monotonic milestones (first PCM
/// buffer, first usable signal, stop request, capture shutdown) and snapshots the default output
/// route before, during, and after capture (anonymous transport type, sample rate, channels,
/// volume, balance). Supports `--mic <UID>` and `--out <file>`.
enum MeetingProbe {
    @MainActor
    static func run(arguments: [String]) -> Int32 {
        guard #available(macOS 14.2, *) else {
            print(#"{"error":"needs macOS 14.2"}"#)
            return 1
        }
        let seconds = arguments.firstIndex(of: "--meeting-audio-probe")
            .flatMap { $0 + 1 < arguments.count ? Double(arguments[$0 + 1]) : nil } ?? 4
        let outPath = arguments.firstIndex(of: "--out")
            .flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }

        if arguments.contains("--dictation-mic") {
            let recorder = Recorder()
            let mic = arguments.firstIndex(of: "--mic")
                .flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
            recorder.preferredInput = { mic }

            let outputBefore = AudioInputs.outputSnapshot()
            let began = ProcessInfo.processInfo.systemUptime
            let msSince = { (t: TimeInterval) in max(0, Int((t - began) * 1000)) }

            var firstBufferMs = -1
            var firstUsableMs = -1
            var shutdownMs = -1
            let shutdownDone = DispatchSemaphore(value: 0)

            recorder.onFirstBuffer = { _ in
                if firstBufferMs < 0 { firstBufferMs = msSince(ProcessInfo.processInfo.systemUptime) }
            }
            recorder.onFirstUsableAudio = { _ in
                if firstUsableMs < 0 { firstUsableMs = msSince(ProcessInfo.processInfo.systemUptime) }
            }
            recorder.onShutdown = {
                shutdownMs = msSince(ProcessInfo.processInfo.systemUptime)
                shutdownDone.signal()
            }

            let startInfo: Recorder.StartInfo
            do {
                startInfo = try recorder.start(lidClosed: Lid.isClosed)
            } catch {
                let err: [String: Any] = ["error": error.localizedDescription]
                emit(err, to: outPath)
                return 1
            }
            let startReturnMs = msSince(ProcessInfo.processInfo.systemUptime)

            // Snapshot output midpoint during recording to catch Bluetooth profile/rate drops.
            let midDeadline = Date().addingTimeInterval(min(seconds / 2, 1.5))
            RunLoop.main.run(until: midDeadline)
            let outputDuring = AudioInputs.outputSnapshot()

            let endDeadline = Date().addingTimeInterval(max(0, seconds - min(seconds / 2, 1.5)))
            RunLoop.main.run(until: endDeadline)

            let stopRequestMs = msSince(ProcessInfo.processInfo.systemUptime)
            let samples = recorder.stop()
            _ = shutdownDone.wait(timeout: .now() + 2.0)

            // Brief wait so Core Audio can reflect post-stop route recovery.
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            let outputAfter = AudioInputs.outputSnapshot()

            // A probe exits without the app's quit handler: put held AirPods back in music mode.
            let headset = HeadsetReady.shared.lastStart
            HeadsetReady.shared.releaseNow(wait: true)

            let peak = samples.map { abs(Int($0)) }.max() ?? 0
            let report: [String: Any] = [
                "dictationMic": [
                    "samples": samples.count,
                    "peak": peak,
                    "startReturnMs": startReturnMs,
                    "firstBufferMs": firstBufferMs,
                    "firstUsableMs": firstUsableMs,
                    "stopRequestMs": stopRequestMs,
                    "shutdownMs": shutdownMs,
                    "inputTransport": startInfo.device.transport.rawValue,
                    "fallbackUsed": startInfo.fallbackReason != nil,
                    "lidClosed": Lid.isClosed,
                    "headsetStep": headset.map { $0.step as Any } ?? NSNull(),
                    "headsetMs": headset.map { $0.ms as Any } ?? NSNull(),
                    "outputBefore": outputBefore?.json ?? NSNull(),
                    "outputDuring": outputDuring?.json ?? NSNull(),
                    "outputAfter": outputAfter?.json ?? NSNull(),
                ] as [String: Any],
            ]
            emit(report, to: outPath)
            return 0
        }

        var bytes: [String: Int] = ["me": 0, "them": 0]
        var peak: [String: Int] = ["me": 0, "them": 0]
        func count(_ track: String, _ data: Data?) {
            guard let data else { return }
            bytes[track, default: 0] += data.count
            data.withUnsafeBytes { raw in
                for i in stride(from: 0, to: raw.count - 1, by: 2) {
                    let sample = Int16(bitPattern: UInt16(raw[i]) | UInt16(raw[i + 1]) << 8)
                    peak[track] = max(peak[track] ?? 0, abs(Int(sample)))
                }
            }
        }
        // --mic-only / --tap-only check the parts on their own.
        let capture = MeetingCapture(mic: !arguments.contains("--tap-only"), tap: !arguments.contains("--mic-only"))
        var ended: [String] = []
        capture.onFrames = { me, them in
            count("me", me)
            count("them", them)
        }
        capture.onEnded = { ended.append($0.rawValue) }
        do {
            try capture.start()
        } catch {
            print(#"{"error":"\#(error)"}"#)
            return 1
        }
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        let tapRate = capture.tapRate
        let tapSamples = capture.tapSamples
        capture.stop()
        let frames = bytes.mapValues { $0 / MeetingAudio.bytesPerFrame }
        let result: [String: Any] = [
            "frames": frames, "peak": peak, "ended": ended, "seconds": seconds, "micRestarts": capture.micRestarts, "micRate": capture.micRate, "tapRate": tapRate, "tapSamples": tapSamples,
        ]
        emit(result, to: outPath)
        return 0
    }

    private static func emit(_ object: [String: Any], to outPath: String?) {
        guard let json = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return }
        print(String(decoding: json, as: UTF8.self))
        if let outPath {
            try? json.write(to: URL(fileURLWithPath: outPath))
        }
    }
}
