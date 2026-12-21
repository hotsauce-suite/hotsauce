import Foundation

/// Settings → This Mac in the app's window (docs/PLAN-one-settings.md). The page reads and changes
/// the app's own settings with `webkit.messageHandlers.hotsauceMacSettings.postMessage`:
/// `{type: 'hello'}` (this web app has the page), `{type: 'get'}`, `{type: 'set', key, value}` and
/// `{type: 'action', action}`. Every answer but hello's is the whole snapshot. Parsing is strict
/// (R9): anything unknown, or a value of the wrong kind, is no request at all.
public enum MacSettingsBridge {
    /// The script message handler the page posts to.
    public static let handlerName = "hotsauceMacSettings"

    public enum Change: Equatable, Sendable {
        case hotkey(Hotkey)
        case mode(DictationMode)
        case edgeGlow(Bool)
        case meetingReminders(Bool)
        case offerCallNotes(Bool)
        case openAtLogin(Bool)
        case showInMenuBar(Bool)
        case historyDays(Int)
        /// A microphone's UID, or nil for the Mac's default.
        case microphone(String?)
        /// Ordered list of preferred microphone UIDs (highest priority first; empty means Mac's default).
        case microphonePriority([String])
        /// Screenshots (docs/PLAN-screenshots.md R15). A chord the Mac refuses changes nothing.
        case screenshotShortcut(ScreenshotShortcut)
        case screenshotCopy(Bool)
        case screenshotSave(Bool)
        case screenshotPreview(Bool)
        case quietAudio(QuietAudio)
        /// Keep a Bluetooth mic ready between dictations (docs/PLAN-dictate-polish.md, R10).
        case keepMicReady(Bool)
        /// A mouse side button as the dictation key (R15).
        case mouseButton(MouseButton)
        /// The Needs you count on the Dock and menu bar icons (docs/PLAN-needs-you.md R8).
        case needsYouCount(Bool)
        /// How words appear while dictating (docs/PLAN-live-dictation.md).
        case liveText(LiveTextMode)
        /// Optional second modifier key for a single Write it out dictation (docs/PLAN-dictate-mode-shortcut.md).
        case writeOutHotkey(Hotkey?)
    }

    /// One of the Mac's microphones, as Settings lists it.
    public struct Microphone: Equatable, Sendable {
        public var id: String
        public var name: String
        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public enum Action: String, CaseIterable, Sendable {
        case allowMicrophone, allowAccessibility, allowLocation, allowNotifications
        case openNotificationSettings, runSetup, clearHistory, disconnect
        case resetScreenshotShortcut, chooseScreenshotFolder, showScreenshotFolder
    }

    public enum Request: Equatable, Sendable {
        case hello
        case get
        case set(Change)
        case action(Action)
        /// This web app's Dictate page has "On this Mac" (docs/PLAN-dictations-page.md R7).
        case helloDictations
        /// The numbers and recent dictations (R1, R2).
        case dictations(DictationRange, search: String)
        /// Copy or paste one dictation (R3).
        case dictation(UUID, DictationAction)
        /// Replace one dictation's text in place ("Try again as…", docs/PLAN-dictate-try-again.md).
        case updateDictation(UUID, text: String, cleaned: Bool)
    }

    public enum DictationAction: String, CaseIterable, Sendable {
        case copy, paste
    }

    /// The longest search the page may send.
    public static let searchLimit = 200

    /// The longest replacement text the page may send (matches server MAX_CLEAN_TEXT).
    public static let updateTextLimit = 40_000

    /// How long dictation history can be kept, as Settings has always offered.
    public static let historyDays = [7, 30, 90]

    public static func parse(_ body: Any) -> Request? {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { return nil }
        switch type {
        case "hello": return message.count == 1 ? .hello : nil
        case "get": return message.count == 1 ? .get : nil
        case "action":
            guard message.count == 2, let name = message["action"] as? String, let action = Action(rawValue: name) else { return nil }
            return .action(action)
        case "set":
            guard message.count == 3, let key = message["key"] as? String, let value = message["value"] else { return nil }
            return change(key: key, value: value).map(Request.set)
        case "helloDictations": return message.count == 1 ? .helloDictations : nil
        case "dictations":
            guard message.count == 3,
                  let range = (message["range"] as? String).flatMap(DictationRange.init(rawValue:)),
                  let search = message["search"] as? String, search.count <= searchLimit
            else { return nil }
            return .dictations(range, search: search)
        case "dictation":
            guard message.count == 3,
                  let id = (message["id"] as? String).flatMap(UUID.init(uuidString:)),
                  let action = (message["action"] as? String).flatMap(DictationAction.init(rawValue:))
            else { return nil }
            return .dictation(id, action)
        case "updateDictation":
            guard message.count == 4,
                  let id = (message["id"] as? String).flatMap(UUID.init(uuidString:)),
                  let text = message["text"] as? String,
                  !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.count <= updateTextLimit,
                  let cleanedValue = message["cleaned"],
                  let cleaned = flag(cleanedValue)
            else { return nil }
            return .updateDictation(id, text: text, cleaned: cleaned)
        default: return nil
        }
    }

    private static func change(key: String, value: Any) -> Change? {
        switch key {
        case "hotkey": return string(value).flatMap(Hotkey.init(rawValue:)).map(Change.hotkey)
        case "mode": return string(value).flatMap(DictationMode.init(rawValue:)).map(Change.mode)
        case "edgeGlow": return flag(value).map(Change.edgeGlow)
        case "meetingReminders": return flag(value).map(Change.meetingReminders)
        case "offerCallNotes": return flag(value).map(Change.offerCallNotes)
        case "openAtLogin": return flag(value).map(Change.openAtLogin)
        case "showInMenuBar": return flag(value).map(Change.showInMenuBar)
        case "microphone":
            if value is NSNull { return .microphone(nil) }
            guard let uid = value as? String, !uid.isEmpty, uid.count <= 512 else { return nil }
            return .microphone(uid)
        case "microphonePriority":
            guard let list = value as? [String], list.count <= 20 else { return nil }
            var seen = Set<String>()
            var cleaned: [String] = []
            for uid in list {
                guard !uid.isEmpty, uid.count <= 512 else { return nil }
                if seen.insert(uid).inserted { cleaned.append(uid) }
            }
            return .microphonePriority(cleaned)
        case "screenshotShortcut":
            guard let text = value as? String, text.count <= 16 else { return nil }
            return ScreenshotShortcut(parsing: text).map(Change.screenshotShortcut)
        case "screenshotCopy": return flag(value).map(Change.screenshotCopy)
        case "screenshotSave": return flag(value).map(Change.screenshotSave)
        case "screenshotPreview": return flag(value).map(Change.screenshotPreview)
        case "quietAudio": return string(value).flatMap(QuietAudio.init(rawValue:)).map(Change.quietAudio)
        case "keepMicReady": return flag(value).map(Change.keepMicReady)
        case "needsYouCount": return flag(value).map(Change.needsYouCount)
        case "liveText": return string(value).flatMap(LiveTextMode.init(rawValue:)).map(Change.liveText)
        case "writeOutHotkey":
            if value is NSNull { return .writeOutHotkey(nil) }
            if let s = string(value), s == "off" { return .writeOutHotkey(nil) }
            return string(value).flatMap(Hotkey.init(rawValue:)).map { .writeOutHotkey($0) }
        case "mouseButton": return string(value).flatMap(MouseButton.init(rawValue:)).map(Change.mouseButton)
        case "historyDays":
            guard let days = number(value), historyDays.contains(days) else { return nil }
            return .historyDays(days)
        default: return nil
        }
    }

    private static func string(_ value: Any) -> String? { value as? String }

    /// A JavaScript boolean only: WebKit hands both booleans and numbers over as NSNumber.
    private static func flag(_ value: Any) -> Bool? {
        isBoolean(value) ? value as? Bool : nil
    }

    private static func number(_ value: Any) -> Int? {
        guard !isBoolean(value), let number = value as? NSNumber else { return nil }
        let double = number.doubleValue
        // Int(exactly:) is nil for fractions, infinities and anything past Int's range (1e300).
        return Int(exactly: double)
    }

    private static func isBoolean(_ value: Any) -> Bool {
        if value is Bool, !(value is NSNumber) { return true }
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    /// What the page shows, as the Mac has it now.
    public struct Snapshot: Equatable, Sendable {
        public var hotkey: Hotkey
        public var mode: DictationMode
        public var edgeGlow: Bool
        public var meetingReminders: Bool
        public var offerCallNotes: Bool
        /// Call detection needs macOS 14.2.
        public var callNotesSupported: Bool
        public var openAtLogin: Bool
        public var showInMenuBar: Bool
        public var menuBarIconHidden: Bool
        public var historyDays: Int
        /// The picked microphone's UID; nil is the Mac's default.
        public var microphoneChoice: String?
        public var microphones: [Microphone]
        public var microphone: Bool
        public var accessibility: Bool
        public var location: Bool
        public var notifications: NotificationsBridge.State
        /// Whether this Mac's Dictate is connected, and as whom when the connection says.
        public var connected: Bool
        public var account: String?
        /// The Screenshots group; nil leaves it out of the answer.
        public var screenshots: Screenshots?
        /// Other apps' sound while dictating (docs/PLAN-dictate-send-and-sounds.md, R12).
        public var quietAudio: QuietAudio = .off
        /// Retired on updated builds; nil omits the toggle on the web while older builds still report Bool.
        public var keepMicReady: Bool? = nil
        /// A mouse side button as the dictation key (R15).
        public var mouseButton: MouseButton = .off
        /// The Needs you count on the Dock and menu bar icons (docs/PLAN-needs-you.md R8).
        public var needsYouCount = true
        /// How words appear while dictating (docs/PLAN-live-dictation.md).
        public var liveText: LiveTextMode = .preview
        /// Optional second modifier key for a single Write it out dictation (docs/PLAN-dictate-mode-shortcut.md).
        public var writeOutHotkey: Hotkey? = nil
        /// Ordered list of preferred microphone UIDs (empty means Mac's default).
        public var microphonePriority: [String] = []

        public struct Screenshots: Equatable, Sendable {
            public var shortcut: ScreenshotShortcut
            /// The folder as people read it ("~/Pictures/Hotsauce Screenshots").
            public var folder: String
            public var afterCapture: ScreenshotAfterCapture

            public init(shortcut: ScreenshotShortcut, folder: String, afterCapture: ScreenshotAfterCapture) {
                self.shortcut = shortcut
                self.folder = folder
                self.afterCapture = afterCapture
            }

            var reply: [String: Any] {
                [
                    "shortcut": shortcut.display,
                    "defaultShortcut": ScreenshotShortcut.default.display,
                    "folder": folder,
                    "copy": afterCapture.copy,
                    "save": afterCapture.save,
                    "preview": afterCapture.preview,
                ]
            }
        }

        public init(
            hotkey: Hotkey, mode: DictationMode, edgeGlow: Bool, meetingReminders: Bool, offerCallNotes: Bool, callNotesSupported: Bool,
            openAtLogin: Bool, showInMenuBar: Bool, menuBarIconHidden: Bool, historyDays: Int,
            microphoneChoice: String?, microphones: [Microphone],
            microphone: Bool, accessibility: Bool, location: Bool, notifications: NotificationsBridge.State, connected: Bool, account: String?
        ) {
            self.hotkey = hotkey
            self.mode = mode
            self.edgeGlow = edgeGlow
            self.meetingReminders = meetingReminders
            self.offerCallNotes = offerCallNotes
            self.callNotesSupported = callNotesSupported
            self.openAtLogin = openAtLogin
            self.showInMenuBar = showInMenuBar
            self.menuBarIconHidden = menuBarIconHidden
            self.historyDays = historyDays
            self.microphoneChoice = microphoneChoice
            self.microphones = microphones
            self.microphone = microphone
            self.accessibility = accessibility
            self.location = location
            self.notifications = notifications
            self.connected = connected
            self.account = account
        }

        /// As the page reads it (apps/web/src/lib/macSettings.ts parseMacSettings).
        public var reply: [String: Any] {
            var reply = base
            if let screenshots { reply["screenshots"] = screenshots.reply }
            reply["quietAudio"] = quietAudio.rawValue
            if let keepMicReady { reply["keepMicReady"] = keepMicReady }
            reply["mouseButton"] = mouseButton.rawValue
            reply["needsYouCount"] = needsYouCount
            reply["liveText"] = liveText.rawValue
            reply["writeOutHotkey"] = writeOutHotkey?.rawValue ?? "off"
            reply["microphonePriority"] = microphonePriority
            // The web offers only the modes this app knows (Write it out came in later).
            reply["modes"] = DictationMode.allCases.map(\.rawValue)
            return reply
        }

        private var base: [String: Any] {
            [
                "hotkey": hotkey.rawValue,
                "mode": mode.rawValue,
                "edgeGlow": edgeGlow,
                "meetingReminders": meetingReminders,
                "offerCallNotes": offerCallNotes,
                "callNotesSupported": callNotesSupported,
                "openAtLogin": openAtLogin,
                "showInMenuBar": showInMenuBar,
                "menuBarIconHidden": menuBarIconHidden,
                "historyDays": historyDays,
                "microphoneChoice": microphoneChoice.map { $0 as Any } ?? NSNull(),
                "microphones": microphones.map { ["id": $0.id, "name": $0.name] },
                "permissions": [
                    "microphone": microphone,
                    "accessibility": accessibility,
                    "location": location,
                    "notifications": notifications.rawValue,
                ] as [String: Any],
                "connected": connected,
                "account": account.map { $0 as Any } ?? NSNull(),
            ]
        }
    }
}

/// Whether ⌘, can open This Mac in the main window, or needs the app's own small window (R11).
public enum SettingsDestination: Equatable, Sendable {
    case thisMacPage
    case fallbackWindow

    /// This Mac only once the page loaded now has said hello: a workspace that's unreachable, or
    /// whose web app predates the page, gets the fallback.
    public static func choose(pageSaidHello: Bool, pageLoaded: Bool) -> SettingsDestination {
        pageSaidHello && pageLoaded ? .thisMacPage : .fallbackWindow
    }

    /// The suite's address for This Mac.
    public static let path = "/settings/mac"

    /// The suite's address for the Dictate page's "On this Mac" (docs/PLAN-dictations-page.md R7).
    public static let dictationsPath = "/dictate/mac#dictations"
}
