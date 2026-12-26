import Foundation

/// The product's name and look, in one place: the suite is being renamed, so nothing else in the
/// app spells the name out. The server has no brand endpoint yet, so these are the values.
/// `scripts/build-app.sh` and `install-app.sh` spell each edition's name out to match `Edition.name`.
public enum Brand {
    /// Which edition this bundle is packaged as. `scripts/build-app.sh` writes
    /// `HotsauceEdition = "voice"` into Info.plist for Hotsauce Voice; full Hotsauce leaves it unset.
    public enum Edition: String, Sendable, Equatable {
        case full
        case voice

        public var name: String { self == .voice ? "Hotsauce Voice" : "Hotsauce" }
        public var bundleId: String { self == .voice ? "dev.hotsauce.voice" : "dev.hotsauce.dictate" }
        public var urlScheme: String { self == .voice ? "hearth-voice" : "hearth" }
        public var altUrlScheme: String { self == .voice ? "hotsauce-voice" : "hotsauce" }
        public var dictateScheme: String { self == .voice ? "hearth-voice-dictate" : "hearth-dictate" }
        public var downloadAssetBase: String { self == .voice ? "HotsauceVoice" : "Hotsauce" }
        public var supportFolderName: String { self == .voice ? "HotsauceVoice" : "HearthDictate" }
        public var homePath: String { self == .voice ? "/meetings" : "/today" }
    }

    public static func edition(from infoDictionary: [String: Any]?) -> Edition {
        (infoDictionary?["HotsauceEdition"] as? String)?.lowercased() == "voice" ? .voice : .full
    }

    public static var edition: Edition { edition(from: Bundle.main.infoDictionary) }
    public static var isVoice: Bool { edition == .voice }

    public static var name: String { edition.name }
    public static var bundleId: String { edition.bundleId }
    /// The accent (the web app's ember), light and dark appearance.
    public static let accentLight: UInt32 = 0xC63D19
    public static let accentDark: UInt32 = 0xFF6A3D
    /// `<scheme>://<path>` opens that path in the app's window.
    public static var urlScheme: String { edition.urlScheme }
    /// Alternate `<scheme>://<path>` accepted for Shortcuts and deep links.
    public static var altUrlScheme: String { edition.altUrlScheme }
    /// `<scheme>://connect?token=…` from the Dictate page.
    public static var dictateScheme: String { edition.dictateScheme }
    /// Base filename under `/downloads/` (`Hotsauce` or `HotsauceVoice`).
    public static var downloadAssetBase: String { edition.downloadAssetBase }
    /// Folder under `~/Library/Application Support/` for connection and dictation history.
    public static var supportFolderName: String { edition.supportFolderName }
    /// Landing path after setup finishes.
    public static var homePath: String { edition.homePath }

    /// The rail's apps, in rail order (apps/web/src/apps/registry.ts), then Settings. The Go menu
    /// lists them all; the first nine get ⌘1…⌘9. apps/web/src/apps/macRail.test.ts keeps the two
    /// lists in step.
    public static let railShortcuts: [(title: String, path: String)] = [
        ("Today", "/today"),
        ("For you", "/for-you"),
        ("Docs", "/docs"),
        ("Meetings", "/meetings"),
        ("Dictate", "/dictate"),
        ("Clips", "/clips"),
        ("Tasks", "/tasks"),
        ("Notes", "/notes"),
        ("Boards", "/boards"),
        ("People", "/people"),
        ("Files", "/files"),
        ("Forms", "/forms"),
        ("Sign", "/sign"),
        ("Send", "/send"),
        ("Check-ins", "/checkins"),
        ("Tables", "/tables"),
        ("Links", "/links"),
        ("Briefcast", "/briefcast"),
        ("Settings", "/settings"),
    ]

    /// The Go menu for Hotsauce Voice: Meetings, Dictate, and Settings only.
    public static let voiceRailShortcuts: [(title: String, path: String)] = [
        ("Meetings", "/meetings"),
        ("Dictate", "/dictate"),
        ("Settings", "/settings"),
    ]

    public static func activeRailShortcuts(for edition: Edition = Brand.edition) -> [(title: String, path: String)] {
        edition == .voice ? voiceRailShortcuts : railShortcuts
    }
}
