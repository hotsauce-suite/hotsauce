import Foundation

/// Hotsauce → Check for Updates… (docs/PLAN-mac-check-for-updates.md): what a check the person
/// asked for found, and what the app says about it.
public enum UpdateCheck {
    public enum Outcome: Equatable, Sendable {
        /// No workspace yet, so no server to ask.
        case noWorkspace
        /// The server didn't answer, or didn't say which Mac app is newest.
        case unreachable
        /// The server answered but offers no Mac app (an older or Mac-less server).
        case notOffered
        /// This build has no version of its own (a development build), so nothing to compare.
        case unversioned
        /// Nothing newer than this copy. `server` is the Hotsauce version the workspace runs, whose
        /// screens the app shows: they update with the server, not with the app.
        case upToDate(version: String?, build: String?, server: String? = nil)
        /// A newer build, and where the updater stands with it.
        case newer(UpdateState)
    }

    /// What the reply's default button does.
    public enum Action: Equatable, Sendable {
        case none
        case restart
        case download
    }

    public struct Message: Equatable, Sendable {
        public let title: String
        public let text: String
        public let button: String
        /// The second button ("Later"), or nil for a single OK.
        public let cancel: String?
        public let action: Action
    }

    /// How often the app asks its server for a newer build while the Mac is awake, when no push
    /// came (docs/PLAN-mac-update-push.md R4). One small request to the member's own server.
    public static let interval: TimeInterval = 15 * 60
    /// Switching to the app checks too, when the last check is this old.
    public static let onActivate: TimeInterval = 5 * 60

    /// Check when the last check is at least `interval` old (or never happened).
    public static func due(lastCheck: Date?, now: Date, every interval: TimeInterval) -> Bool {
        guard let lastCheck else { return true }
        return now.timeIntervalSince(lastCheck) >= interval
    }

    /// After a download of `version` failed for a reason that may pass (network, a disk image that
    /// didn't mount), when to try that version again: 10 minutes, doubling to at most 2 hours, so
    /// frequent checks on a bad connection don't fetch the app over and over.
    public struct RetryAfterFailure: Equatable, Sendable {
        public let version: String
        public let notBefore: Date
        public let wait: TimeInterval

        public static let first: TimeInterval = 10 * 60
        public static let longest: TimeInterval = 2 * 3_600

        public init(version: String, notBefore: Date, wait: TimeInterval) {
            self.version = version
            self.notBefore = notBefore
            self.wait = wait
        }

        /// The wait after another failure of `version`, following `previous`.
        public static func after(_ previous: RetryAfterFailure?, version: String, now: Date) -> RetryAfterFailure {
            let wait = previous?.version == version ? min(previous!.wait * 2, longest) : first
            return RetryAfterFailure(version: version, notBefore: now.addingTimeInterval(wait), wait: wait)
        }

        /// Whether a download of `version` should wait.
        public func holds(_ version: String, now: Date) -> Bool {
            self.version == version && now < notBefore
        }
    }

    /// After waking: check when the last check is a whole interval old.
    public static func dueOnWake(lastCheck: Date?, now: Date) -> Bool {
        due(lastCheck: lastCheck, now: now, every: interval)
    }

    /// "0.62.4 (build 140)", "0.62.4", or nil.
    public static func versionText(_ version: String?, build: String?) -> String? {
        guard let version = AppVersion.valid(version) else { return nil }
        return AppVersion.validBuild(build).map { "\(version) (build \($0))" } ?? version
    }

    /// The reply for `outcome`; `downloading` is the one that waits, and asks again once ready.
    public static func message(_ outcome: Outcome, name: String = Brand.name) -> Message {
        switch outcome {
        case .noWorkspace:
            return Message(
                title: "Connect to a workspace first",
                text: "\(name) checks for updates with your workspace. Choose one in the setup window, then check again.",
                button: "OK", cancel: nil, action: .none)
        case .unreachable:
            return Message(
                title: "Couldn’t check for updates",
                text: "Your workspace didn’t answer. Check your connection and try again.",
                button: "OK", cancel: nil, action: .none)
        case .notOffered:
            return Message(
                title: "No updates offered here",
                text: "Your workspace doesn’t offer Mac app updates yet. Ask whoever runs it to update the server.",
                button: "OK", cancel: nil, action: .none)
        case .unversioned:
            return Message(
                title: "Can’t check this build",
                text: "This copy of \(name) has no version number (a development build), so there’s nothing to compare.",
                button: "OK", cancel: nil, action: .none)
        case .upToDate(let version, let build, let server):
            if let server = AppVersion.valid(server), let mine = versionText(version, build: build),
               AppVersion.valid(version) != server {
                // The workspace is on a newer (or older) Hotsauce than the app's own number: say
                // which is which, so a check that finds nothing doesn't look like a missed update.
                return Message(
                    title: "The Mac app is up to date",
                    text: "\(name) \(mine) is the newest Mac app. \(name) \(server) comes from your workspace, so its screens update on their own. Press ⌘R if one looks out of date.",
                    button: "OK", cancel: nil, action: .none)
            }
            let which = versionText(version, build: build).map { "\(name) \($0)" } ?? "This copy of \(name)"
            return Message(
                title: "You’re up to date",
                text: "\(which) is the newest version.",
                button: "OK", cancel: nil, action: .none)
        case .newer(.ready(let v)):
            return Message(
                title: "\(name) \(v) is ready",
                text: "Restart to update. \(name) reopens in a few seconds, with its permissions kept.",
                button: "Restart Now", cancel: "Later", action: .restart)
        case .newer(.downloading(let v)):
            return Message(
                title: "Downloading \(name) \(v)…",
                text: "It’s getting ready in the background. You’ll be asked to restart when it’s done.",
                button: "OK", cancel: nil, action: .none)
        case .newer(.available(let v)):
            return Message(
                title: "\(name) \(v) is out",
                text: "\(name) couldn’t install it by itself this time. Download the new version and drag it into Applications, replacing this one.",
                button: "Download", cancel: "Later", action: .download)
        case .newer(.none):
            return message(.upToDate(version: nil, build: nil), name: name)
        }
    }
}

/// The About panel's extras.
public enum AboutInfo {
    /// Where the app's source lives; the About panel links to it.
    public static let sourceURL = URL(string: "https://github.com/hotsauce-suite/hotsauce")!
    /// The help center (Help → Hotsauce Help).
    public static let helpURL = URL(string: "https://hotsauce.work/help")!
    /// Why Hotsauce, the short page on why it's made this way (Help → Why Hotsauce).
    public static let whyURL = URL(string: "https://hotsauce.work/why")!
    /// The FAQ, opening on "Does it do X?" (Help → Hotsauce FAQ).
    public static let faqURL = URL(string: "https://hotsauce.work/faq#does-it-do")!
    /// The link's text: the address without its scheme.
    public static var sourceLabel: String { "github.com" + sourceURL.path }
}
