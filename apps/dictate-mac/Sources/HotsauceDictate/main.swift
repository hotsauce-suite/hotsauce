import AppKit
import DictateCore

// `HotsauceDictate --transcribe-file <path> [--literal]` runs one upload and prints the result,
// for automated end-to-end tests. Anything else starts the app.
if let index = CommandLine.arguments.firstIndex(of: "--render-previews"), index + 1 < CommandLine.arguments.count {
    let folder = CommandLine.arguments[index + 1]
    let dark = CommandLine.arguments.contains("--dark")
    exit(MainActor.assumeIsolated { Previews.render(to: folder, dark: dark) })
}
if let index = CommandLine.arguments.firstIndex(of: "--render-app-icon"), index + 1 < CommandLine.arguments.count {
    exit(MainActor.assumeIsolated { ProductMark.renderIconset(to: CommandLine.arguments[index + 1]) })
}
if CommandLine.arguments.contains("--self-test") {
    exit(MainActor.assumeIsolated { SelfTest.run(arguments: CommandLine.arguments) })
}
if CommandLine.arguments.contains("--meeting-audio-probe") {
    exit(MainActor.assumeIsolated { MeetingProbe.run(arguments: CommandLine.arguments) })
}
if CommandLine.arguments.contains("--call-probe") {
    // Prints, every 2 s for the given seconds, which other app is using the mic (call detection).
    let args = CommandLine.arguments
    let seconds = args.firstIndex(of: "--call-probe").flatMap { args.indices.contains($0 + 1) ? Double(args[$0 + 1]) : nil } ?? 10
    if #available(macOS 14.2, *) {
        var left = seconds
        while left > 0 {
            MainActor.assumeIsolated {
                let snapshot = CallDetector.micUsers()
                let users = snapshot.map { user in
                    let candidate = MicApps.isCallCandidate(user.bundleID, ownBundleID: Bundle.main.bundleIdentifier)
                    return "\(user.pid):\(user.bundleID ?? "?"):\(candidate ? "candidate" : "ignored"):\(CallDetector.appName(of: user) ?? "no app")"
                }
                print("\(CallDetector.callAppUsingMic(snapshot) ?? "-")  [\(users.joined(separator: ", "))]")
            }
            fflush(stdout)
            Thread.sleep(forTimeInterval: 2)
            left -= 2
        }
        print("last decision: \(UserDefaults.standard.string(forKey: CallDetector.decisionKey) ?? "none yet")")
        exit(0)
    }
    print("needs macOS 14.2")
    exit(1)
}
if let index = CommandLine.arguments.firstIndex(of: "--render-edge-glow"), index + 1 < CommandLine.arguments.count {
    exit(MainActor.assumeIsolated { EdgeGlowPreview.render(to: CommandLine.arguments[index + 1]) })
}
if let index = CommandLine.arguments.firstIndex(of: "--render-screenshot-editor"), index + 1 < CommandLine.arguments.count {
    exit(MainActor.assumeIsolated { EditorRender.render(to: CommandLine.arguments[index + 1]) })
}
if let index = CommandLine.arguments.firstIndex(of: "--render-screenshot-overlay"), index + 1 < CommandLine.arguments.count {
    exit(MainActor.assumeIsolated { ScreenshotRender.render(to: CommandLine.arguments[index + 1]) })
}
if CommandLine.arguments.contains("--edge-glow-demo") {
    exit(MainActor.assumeIsolated { EdgeGlowDemo.run(arguments: CommandLine.arguments) })
}
if let index = CommandLine.arguments.firstIndex(of: "--download-speech-model"), index + 1 < CommandLine.arguments.count {
    exit(SpeechModelProbe.download(into: CommandLine.arguments[index + 1]))
}
if CommandLine.arguments.contains("--on-device-file") {
    exit(OnDeviceProbe.run(arguments: CommandLine.arguments))
}
if CommandLine.arguments.contains("--transcribe-file") {
    exit(CLI.run(arguments: Array(CommandLine.arguments.dropFirst())))
}

// Another copy is already listening to the dictation key: two copies paste every dictation twice.
if !MainActor.assumeIsolated({ OneCopyGuard.mayRun() }) {
    exit(0)
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}
