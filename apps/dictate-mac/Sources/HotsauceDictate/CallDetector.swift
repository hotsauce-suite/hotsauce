import AppKit
import ApplicationServices
import CoreAudio
import DictateCore
import OSLog
import UserNotifications

/// "Meeting detected · Take notes" when a call starts, and "the call ended" while one is recording
/// (docs/PLAN-record-any-call.md, slice 4). Every second it asks Core Audio which other apps are
/// using the microphone; `CallWatch` decides. It only offers: nothing records until the member
/// starts a meeting.
@available(macOS 14.2, *)
@MainActor
final class CallDetector {
    private let suite: SuiteWindow
    private let reminders: Reminders
    private let offer: CallOffer
    private let isEnabled: () -> Bool
    private var watch = CallWatch()
    /// The app on the current call, for the decision log: when a call ends no app holds the mic.
    private var callApp: String?
    private var timer: Timer?
    /// Tag identifying cards shown by call detection, so hiding never clears a proactive reminder card.
    private static let offerTag = "call"
    /// Tag identifying floating call-ended cards.
    private static let callEndTag = "call-end"
    /// Serial background queue for Core Audio and Accessibility IPC so slow browsers never stall UI.
    private let probeQueue = DispatchQueue(label: "dev.hotsauce.dictate.calls", qos: .utility)
    private var probing = false
    /// Every second, so a call is offered about as soon as it takes the mic.
    private static let tick: TimeInterval = 1

    init(suite: SuiteWindow, reminders: Reminders, offer: CallOffer, isEnabled: @escaping () -> Bool) {
        self.suite = suite
        self.reminders = reminders
        self.offer = offer
        self.isEnabled = isEnabled
    }

    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: Self.tick, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.check() }
        }
    }

    func check() {
        guard isEnabled() else {
            watch = CallWatch()
            withdrawOffer()
            return
        }
        guard !probing else { return }
        probing = true
        // Until a call has started, a browser's window titles are read fresh, so a Meet tab
        // that just opened is recognised on the tick its mic starts.
        let fresh = !watch.isInCall
        probeQueue.async { [weak self] in
            let call = Self.callUsingMic(Self.micUsers(), fresh: fresh)
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.probing = false
                self.apply(call)
            }
        }
    }

    private func apply(_ call: Call?) {
        guard isEnabled() else {
            watch = CallWatch()
            withdrawOffer()
            return
        }
        let now = Date()
        let action = watch.update(micApp: call?.name, recording: suite.recordingMeetingSession, now: now, sure: call?.sure ?? false)
        switch action {
        case .offerNotes(let name):
            callApp = name
            switch reminders.match(at: now, windowTitles: call?.titles ?? []) {
            case .one(let meeting):
                if reminders.wasRecentlyAccepted(meeting, at: now) {
                    reminders.withdraw(meeting)
                    record(name, "not offered: reminder already accepted for “\(meeting.title)”")
                    return
                }
                // Replace the proactive reminder card in place with the active-call offer.
                record(name, "offered for “\(meeting.title)”")
                withdrawReminders(at: now)
                offerNotes(title: meeting.displayTitle, app: name, detail: reminders.prepLine(for: meeting),
                           path: meeting.callStartPath(app: name))
            case .choose(let meetings):
                record(name, "asked which of \(meetings.count) meetings: \(meetings.map { "“\($0.title)”" }.joined(separator: ", "))")
                withdrawReminders(at: now)
                offerChoice(of: meetings, app: name)
            case .none:
                record(name, "offered")
                offerNotes(title: "Meeting detected", app: name, path: MicApps.startPath(app: name))
            }
        case .callEnded(let session):
            record(callApp, "call ended while recording")
            withdrawOffer()
            suite.meetingCallEnded(session: session)
            let appLabel = callApp ?? "Call"
            offer.show(
                title: "Call ended",
                subtitle: "\(appLabel) · Stopping notes in 30 seconds",
                primaryLabel: "Open \(Brand.name)",
                showFor: 30,
                tag: Self.callEndTag,
                primaryAction: { [weak self] in
                    self?.suite.show()
                }
            )
            notify(id: "call-end", title: "The call ended",
                   body: "\(Brand.name) stops taking notes in 30 seconds. Open \(Brand.name) to keep recording.",
                   path: nil, app: callApp)
        case .callResumed(let session):
            record(callApp, "call took the mic back: stop countdown called off")
            offer.hide(ifTag: Self.callEndTag)
            suite.meetingCallResumed(session: session)
        case .manualCallEnded(let session):
            record(callApp, "call ended while manually recording")
            withdrawOffer()
            let appLabel = callApp ?? "Meeting"
            offer.show(
                title: "Call ended — still recording?",
                subtitle: appLabel,
                primaryLabel: "Stop & save",
                secondaryLabel: "Keep recording",
                showFor: 60,
                tag: Self.callEndTag,
                primaryAction: { [weak self] in
                    guard let self else { return }
                    self.record(self.callApp, "stop & save pressed on manual call-end card")
                    self.suite.meetingCallEnded(session: session)
                    self.suite.show()
                },
                secondaryAction: { [weak self] in
                    self?.record(self?.callApp, "keep recording pressed on manual call-end card")
                }
            )
            notify(id: "call-end-manual", title: "Call ended — still recording?",
                   body: "\(appLabel) ended while \(Brand.name) is still recording. Open \(Brand.name) to stop and save.",
                   path: nil, app: callApp)
        case .callOver:
            record(callApp, suite.recordingMeetingSession == nil
                ? "call ended (nothing recording)"
                : "call ended (the recording didn’t start during this call, or the call was under a minute)")
            withdrawOffer()
        case .skipped(let name, .recording):
            callApp = name
            // Already taking notes: the meeting's reminder has nothing left to offer.
            withdrawReminders(at: now)
            record(name, "not offered: a meeting was already recording")
        case .skipped(let name, .cooldown):
            callApp = name
            record(name, "not offered: offered for this app in the last 10 minutes")
        case nil:
            break
        }
    }

    /// The latest call decision, so `defaults read <bundle id> status.callLastDecision` explains a
    /// missed offer: "<ISO time> <app> <decision>".
    nonisolated static let decisionKey = "status.callLastDecision"

    /// The last few decisions, newest last, so a call that wasn't stopped can be traced through its
    /// whole story (offer, take notes, end), not only its last step:
    /// `defaults read <bundle id> status.callDecisions`.
    nonisolated static let historyKey = "status.callDecisions"
    nonisolated static let historyLimit = 30
    private static let logger = Logger(subsystem: "dev.hotsauce.dictate", category: "calls")

    private func record(_ app: String?, _ decision: String) {
        let line = "\(ISO8601DateFormatter().string(from: Date())) \(app ?? "call") \(decision)"
        UserDefaults.standard.set(line, forKey: Self.decisionKey)
        var history = UserDefaults.standard.stringArray(forKey: Self.historyKey) ?? []
        history.append(line)
        UserDefaults.standard.set(Array(history.suffix(Self.historyLimit)), forKey: Self.historyKey)
        Self.logger.notice("\(line, privacy: .public)")
    }

    /// "Meeting detected" with one button, like Granola's (docs/PLAN-granola-calls.md): Take notes
    /// opens the meeting, which starts listening to the mic and the Mac's sound at once.
    private func offerNotes(title: String, app: String, detail: String? = nil, path: String) {
        offer.show(title: title, subtitle: app, detail: detail, tag: Self.offerTag) { [weak self] in
            self?.takeNotes(app: app, path: path)
        }
    }

    /// Several meetings start together and the call doesn't say which it is: a button each, and one
    /// for a call that is none of them.
    private func offerChoice(of meetings: [UpcomingMeeting], app: String) {
        var choices = meetings.prefix(CallOffer.mostChoices - 1).map { meeting in
            CallOffer.Choice(title: meeting.displayTitle, detail: meeting.choiceDetail, label: "Take notes", action: { [weak self] in
                self?.takeNotes(app: app, path: meeting.callStartPath(app: app))
            })
        }
        choices.append(CallOffer.Choice(title: "Another call", detail: "Not on this list", label: "Take notes", action: { [weak self] in
            self?.takeNotes(app: app, path: MicApps.startPath(app: app))
        }))
        offer.choose(title: "Which meeting is this?", subtitle: app + CallOffer.unlisted(meetings.count - (CallOffer.mostChoices - 1)), choices: choices,
                     showFor: CallOffer.showFor, tag: Self.offerTag)
    }

    private func takeNotes(app: String, path: String) {
        record(app, "take notes pressed")
        suite.show()
        suite.open(path: path)
    }

    private func withdrawReminders(at now: Date) {
        for meeting in reminders.remindedMeetings(at: now) { reminders.withdraw(meeting) }
    }

    /// An offer left up after its call ended would start listening later.
    private func withdrawOffer() {
        offer.hide(ifTag: Self.offerTag)
    }

    /// Shown through the meeting reminders' notification delegate, which opens `path` on click.
    private func notify(id: String, title: String, body: String, path: String?, app: String?) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
            guard granted else {
                let reason = error.map { ": \($0.localizedDescription)" } ?? ""
                Task { @MainActor in self.record(app, "notification refused by macOS\(reason)") }
                return
            }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            if let path { content.userInfo = ["path": path] }
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
        }
    }

    // MARK: Core Audio

    /// A process using the microphone, as Core Audio reports it.
    struct MicUser: Sendable {
        let pid: pid_t
        let bundleID: String?
    }

    /// A call another app is on.
    struct Call: Sendable {
        let name: String
        /// A call app, or a browser whose window shows a call service.
        let sure: Bool
        /// The browser's window titles, which can name the meeting; none for an app.
        var titles: [String] = []
    }

    /// Every process with its input running.
    nonisolated static func micUsers() -> [MicUser] {
        processObjects().compactMap { process in
            guard (uint32(process, kAudioProcessPropertyIsRunningInput) ?? 0) != 0 else { return nil }
            let pid = pid_t(bitPattern: uint32(process, kAudioProcessPropertyPID) ?? 0)
            return MicUser(pid: pid, bundleID: string(process, kAudioProcessPropertyBundleID))
        }
    }

    /// The name of another app in `users` (one Core Audio snapshot) that could be on a call, or nil.
    nonisolated static func callAppUsingMic(_ users: [MicUser]) -> String? {
        callUsingMic(users, fresh: false)?.name
    }

    /// The call in `users`, and whether it surely is one: a call app, or a browser whose window
    /// shows a call service. A browser on some other site is a call only once it has held the mic
    /// for a few seconds. A sure call comes first when several apps hold the mic.
    nonisolated static func callUsingMic(_ users: [MicUser], fresh: Bool) -> Call? {
        let own = Bundle.main.bundleIdentifier
        let ownPID = ProcessInfo.processInfo.processIdentifier
        var unsure: Call?
        var seen = Set<String>()
        for user in users where user.pid != ownPID {
            // Chrome and its helpers can all hold the mic: read each app once per tick.
            let key = user.bundleID.map(MicApps.mainBundleID) ?? "pid \(user.pid)"
            guard MicApps.isCallCandidate(user.bundleID, ownBundleID: own), seen.insert(key).inserted,
                  let call = call(of: user, fresh: fresh) else { continue }
            if call.sure { return call }
            unsure = unsure ?? call
        }
        return unsure
    }

    /// The app with a Dock icon behind a process (itself, or the app a helper belongs to). Drivers,
    /// agents and background services have none and never count as a call.
    nonisolated static func appName(of user: MicUser) -> String? {
        call(of: user, fresh: false)?.name
    }

    nonisolated private static func call(of user: MicUser, fresh: Bool) -> Call? {
        // FaceTime and iPhone calls: the audio runs in a background service, not the FaceTime app.
        if user.bundleID == "com.apple.avconferenced" { return Call(name: "FaceTime", sure: true) }
        var candidates: [NSRunningApplication] = []
        if let bundleID = user.bundleID {
            candidates += NSRunningApplication.runningApplications(withBundleIdentifier: MicApps.mainBundleID(bundleID))
        }
        if let app = NSRunningApplication(processIdentifier: user.pid) { candidates.append(app) }
        guard let app = candidates.first(where: { $0.activationPolicy == .regular }),
              let name = app.localizedName else { return nil }
        // A call in a browser is named for the service in its window ("Google Meet").
        guard MicApps.isBrowser(user.bundleID) else {
            return Call(name: name, sure: MicApps.isMeetingApp(user.bundleID))
        }
        let titles = windowTitles(of: app.processIdentifier, fresh: fresh)
        let service = MicApps.callName(windowTitles: titles, browser: name)
        return Call(name: service, sure: MicApps.isSureService(service), titles: titles)
    }

    /// The titles of an app's windows (each browser window shows its front tab's title), read
    /// through Accessibility, which Dictate already has. Without it: none, and the browser's name.
    nonisolated static func windowTitles(of pid: pid_t, fresh: Bool = false) -> [String] {
        // During a call, read at most every 30 s per app: a busy browser can be slow to answer.
        // Before one, `fresh` reads every time (on probeQueue, off the main thread).
        titleCacheLock.lock()
        if !fresh, let cached = titleCache, cached.pid == pid, Date().timeIntervalSince(cached.at) < 30 {
            titleCacheLock.unlock()
            return cached.titles
        }
        titleCacheLock.unlock()
        let titles = readWindowTitles(of: pid)
        titleCacheLock.lock()
        titleCache = (pid, Date(), titles)
        titleCacheLock.unlock()
        return titles
    }

    nonisolated(unsafe) private static var titleCache: (pid: pid_t, at: Date, titles: [String])?
    private static let titleCacheLock = NSLock()

    nonisolated private static func readWindowTitles(of pid: pid_t) -> [String] {
        guard AXIsProcessTrusted() else { return [] }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        var windows: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows) == .success,
              let list = windows as? [AXUIElement] else { return [] }
        return list.prefix(20).compactMap { window in
            AXUIElementSetMessagingTimeout(window, 0.25)
            var title: CFTypeRef?
            guard AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title) == .success else { return nil }
            return title as? String
        }
    }

    nonisolated private static func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }

    nonisolated private static func processObjects() -> [AudioObjectID] {
        var address = address(kAudioHardwarePropertyProcessObjectList)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    nonisolated private static func uint32(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = address(selector)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr ? value : nil
    }

    nonisolated private static func string(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
        var address = address(selector)
        var value: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr, let value else { return nil }
        return value.takeRetainedValue() as String
    }
}
