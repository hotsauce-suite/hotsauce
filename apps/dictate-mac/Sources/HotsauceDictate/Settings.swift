import DictateCore
import Foundation

/// Preferences, in UserDefaults. The connection is in ConnectionStore; dictation history in HistoryStore.
final class Settings {
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var mode: DictationMode {
        get { DictationMode(rawValue: defaults.string(forKey: "mode") ?? "") ?? .clean }
        set { defaults.set(newValue.rawValue, forKey: "mode") }
    }

    var hotkey: Hotkey {
        get { Hotkey(rawValue: defaults.string(forKey: "hotkey") ?? "") ?? .rightOption }
        set {
            if defaults.string(forKey: "writeOutHotkey") == newValue.rawValue {
                defaults.removeObject(forKey: "writeOutHotkey")
            }
            defaults.set(newValue.rawValue, forKey: "hotkey")
        }
    }

    /// Optional second modifier key for a single Write it out dictation without changing the
    /// default mode (docs/PLAN-dictate-mode-shortcut.md, R1). Nil means Off.
    var writeOutHotkey: Hotkey? {
        get {
            guard let raw = defaults.string(forKey: "writeOutHotkey"),
                  let key = Hotkey(rawValue: raw),
                  key != hotkey
            else { return nil }
            return key
        }
        set {
            if let newValue, newValue != hotkey {
                defaults.set(newValue.rawValue, forKey: "writeOutHotkey")
            } else {
                defaults.removeObject(forKey: "writeOutHotkey")
            }
        }
    }

    /// How long dictation history stays on this Mac: 7, 30 or 90 days.
    var retentionDays: Int {
        get { [7, 30, 90].contains(defaults.integer(forKey: "retentionDays")) ? defaults.integer(forKey: "retentionDays") : 30 }
        set { defaults.set(newValue, forKey: "retentionDays") }
    }

    /// The microphone dictation records from, by its Core Audio UID; nil is the Mac's default.
    var microphoneUID: String? {
        get { microphonePriority.first }
        set {
            if let uid = newValue, !uid.isEmpty {
                microphonePriority = [uid]
            } else {
                microphonePriority = []
            }
        }
    }

    /// Ordered list of preferred microphone Core Audio UIDs; empty means Mac's default.
    /// Automatically migrates any legacy single `microphoneUID` if no priority list was saved yet.
    var microphonePriority: [String] {
        get {
            if let saved = defaults.stringArray(forKey: "microphonePriority") {
                return saved.filter { !$0.isEmpty }
            }
            if let legacy = defaults.string(forKey: "microphoneUID"), !legacy.isEmpty {
                return [legacy]
            }
            return []
        }
        set {
            let cleaned = newValue.filter { !$0.isEmpty }
            defaults.set(cleaned, forKey: "microphonePriority")
            defaults.set(cleaned.first, forKey: "microphoneUID")
        }
    }

    /// The menu bar icon; on by default. With it off the app is reached from Applications.
    var showInMenuBar: Bool {
        get { defaults.object(forKey: "showInMenuBar") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "showInMenuBar") }
    }

    /// The Needs you count on the Dock and menu bar icons (docs/PLAN-needs-you.md R8); on by default.
    var needsYouCount: Bool {
        get { defaults.object(forKey: NeedsYou.countKey) as? Bool ?? true }
        set { defaults.set(newValue, forKey: NeedsYou.countKey) }
    }

    /// Other apps' sound while dictating (docs/PLAN-dictate-send-and-sounds.md, R12); left alone
    /// unless the member picks Lower or Mute.
    var quietAudio: QuietAudio {
        get { defaults.string(forKey: QuietAudio.key).flatMap(QuietAudio.init(rawValue:)) ?? .off }
        set { defaults.set(newValue.rawValue, forKey: QuietAudio.key) }
    }

    /// The glow around the window being dictated into; on by default.
    var edgeGlow: Bool {
        get { EdgeGlowSetting.isOn(defaults) }
        set { EdgeGlowSetting.set(newValue, in: defaults) }
    }

    /// How words appear while dictating (docs/PLAN-live-dictation.md); floating preview by default.
    var liveText: LiveTextMode {
        get { defaults.string(forKey: LiveTextMode.key).flatMap(LiveTextMode.init(rawValue:)) ?? .preview }
        set { defaults.set(newValue.rawValue, forKey: LiveTextMode.key) }
    }

    /// The suite's server when set in Settings; otherwise the one Dictate is connected to.
    var suiteServer: URL? {
        get { defaults.string(forKey: "suiteServer").flatMap(ConnectLink.normalizedServer) }
        set { defaults.set(newValue?.absoluteString, forKey: "suiteServer") }
    }

    /// Notifications a minute before meetings; on by default.
    var meetingReminders: Bool {
        get { defaults.object(forKey: "meetingReminders") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "meetingReminders") }
    }

    /// "Meeting detected · Take notes" when a call starts in another app or a browser; on by default.
    var offerCallNotes: Bool {
        get { defaults.object(forKey: "offerCallNotes") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "offerCallNotes") }
    }

    /// The app finished a browser sign-in on this Mac (the setup window's Sign in step).
    var appSignedIn: Bool {
        get { defaults.bool(forKey: "appSignedIn") }
        set { defaults.set(newValue, forKey: "appSignedIn") }
    }

    /// The one-time check that a Mac set up before the setup steps counts as signed in ran.
    var setupStepsMigrated: Bool {
        get { defaults.bool(forKey: "setupStepsMigrated") }
        set { defaults.set(newValue, forKey: "setupStepsMigrated") }
    }

    var hasOnboarded: Bool {
        get { defaults.bool(forKey: "hasOnboarded") }
        set { defaults.set(newValue, forKey: "hasOnboarded") }
    }
}
