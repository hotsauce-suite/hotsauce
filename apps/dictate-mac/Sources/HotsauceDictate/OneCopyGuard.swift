import AppKit
import DictateCore

/// Keeps a single copy of the app running (docs/PLAN-dictate-paste-once.md, R2). Two copies each
/// watch the dictation key, so one dictation was written up and pasted twice. Runs before the app
/// starts its key tap.
enum OneCopyGuard {
    /// Whether an app bundle sits directly in an Applications folder (not the disk image, a
    /// translocated path, Downloads or a build folder).
    static func isInstalled(_ bundleURL: URL?) -> Bool {
        guard let folder = bundleURL?.standardizedFileURL.deletingLastPathComponent() else { return false }
        return (FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask)
            + FileManager.default.urls(for: .applicationDirectory, in: .userDomainMask))
            .contains { $0.standardizedFileURL == folder }
    }

    /// The copy's build number from its Info.plist; 0 when it can't be read.
    static func build(of bundleURL: URL?) -> Int {
        guard let bundleURL, let version = Bundle(url: bundleURL)?.infoDictionary?["CFBundleVersion"] as? String else { return 0 }
        return Int(version) ?? 0
    }

    /// False when this copy should quit at once, before anything else starts.
    static func mayRun() -> Bool {
        guard let bundleID = Bundle.main.bundleIdentifier else { return true }
        let me = ProcessInfo.processInfo.processIdentifier
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { $0.processIdentifier != me && isAlive($0.processIdentifier) }
        let decision = OneCopy.decide(
            me: .init(pid: me, installed: isInstalled(Bundle.main.bundleURL), build: build(of: Bundle.main.bundleURL)),
            others: running.map { .init(pid: $0.processIdentifier, installed: isInstalled($0.bundleURL), build: build(of: $0.bundleURL)) }
        )
        switch decision {
        case .run:
            return true
        case let .quitOthers(pids):
            let others = running.filter { pids.contains($0.processIdentifier) }
            others.forEach { $0.terminate() }
            // Give them a moment to save their history; one that hangs is made to quit.
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                others.filter { isAlive($0.processIdentifier) }.forEach { $0.forceTerminate() }
            }
            return true
        case let .quitSelf(activate):
            // A copy still quitting (a restart, an update, the install script) is waited for:
            // once it's gone, this one is the copy that runs.
            let deadline = Date().addingTimeInterval(quittingGrace)
            while Date() < deadline {
                if !running.contains(where: { isAlive($0.processIdentifier) }) { return true }
                RunLoop.current.run(until: Date().addingTimeInterval(0.1))
            }
            running.first { $0.processIdentifier == activate }?.activate()
            return false
        }
    }

    /// How long a copy that is on its way out gets before this one gives way to it.
    static let quittingGrace: TimeInterval = 3

    /// The process still exists (`kill` with no signal only asks).
    private static func isAlive(_ pid: pid_t) -> Bool {
        kill(pid, 0) == 0 || errno == EPERM
    }
}
