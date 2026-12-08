import AppKit
import DictateCore
import UserNotifications

/// Native meeting reminders: every 30 seconds, the member's upcoming meetings from the suite's
/// calendar API (asked through the signed-in page, so no other credential is needed), and a
/// notification a minute before each one with attendees or a call link. Clicking it opens the
/// call link (when there is one) and starts taking notes for that meeting in the app's window;
/// "Just take notes" does only the second.
@MainActor
final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    private let suite: SuiteWindow
    private let isEnabled: () -> Bool
    private var planner = ReminderPlanner()
    private var timer: Timer?
    private var running = false
    /// Keeps App Nap from stretching the 30 s check past the 90 s lead while no window is seen.
    private var activity: NSObjectProtocol?
    private static let tick: TimeInterval = 30
    /// Each reminded meeting's prep line, by meeting id, for the call card (PLAN-meeting-prep R11).
    private var prepLines: [String: String] = [:]

    init(suite: SuiteWindow, isEnabled: @escaping () -> Bool) {
        self.suite = suite
        self.isEnabled = isEnabled
        super.init()
    }

    nonisolated private static let withLink = "meeting-with-link"
    nonisolated private static let withoutLink = "meeting"
    nonisolated private static let joinAction = "join"
    nonisolated private static let notesAction = "notes"
    nonisolated private static let updateCategory = "app-update"
    nonisolated private static let updateAction = "update"
    /// "Restart to update" on the update notification (docs/PLAN-mac-self-update.md U10).
    var installUpdate: () -> Void = {}
    /// A click on the update notification itself: Settings → Apps, no restart.
    var showUpdate: () -> Void = {}

    func start() {
        UNUserNotificationCenter.current().delegate = self
        let join = UNNotificationAction(identifier: Self.joinAction, title: "Join and take notes", options: [.foreground])
        let notes = UNNotificationAction(identifier: Self.notesAction, title: "Just take notes", options: [.foreground])
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: Self.withLink, actions: [join, notes], intentIdentifiers: []),
            UNNotificationCategory(identifier: Self.withoutLink, actions: [notes], intentIdentifiers: []),
            UNNotificationCategory(
                identifier: Self.updateCategory,
                actions: [UNNotificationAction(identifier: Self.updateAction, title: "Restart to update", options: [])],
                intentIdentifiers: []
            ),
        ])
        if isEnabled() { requestAuthorization() }
        updateActivity()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: Self.tick, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.check() }
        }
        // Not at once: the page needs a moment to load and sign in.
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in self?.check() }
    }

    /// Asks macOS once; the member can change it later in System Settings → Notifications.
    func requestAuthorization(_ done: ((Bool) -> Void)? = nil) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            DispatchQueue.main.async { done?(granted) }
        }
    }

    /// Whether macOS lets the app show notifications.
    func authorizationStatus(_ done: @escaping (UNAuthorizationStatus) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status = settings.authorizationStatus
            DispatchQueue.main.async { done(status) }
        }
    }

    func check() {
        updateActivity()
        guard isEnabled(), !running else { return }
        running = true
        Task { @MainActor in
            defer { running = false }
            let now = Date()
            let format = ISO8601DateFormatter()
            let from = format.string(from: now)
            let to = format.string(from: now.addingTimeInterval(ReminderPlanner.lookahead))
            guard let result = await suite.apiGet("/api/calendar/upcoming?from=\(from)&to=\(to)") else { return }
            UserDefaults.standard.set(result.status, forKey: "status.remindersLastStatus")
            guard result.status == 200, let body = result.body,
                  let meetings = try? UpcomingMeeting.decodeList(body)
            else { return }
            UserDefaults.standard.set(Date(), forKey: "status.remindersLastChecked")
            for meeting in planner.due(meetings, now: now) {
                let prep = await prepLine(meeting)
                if let prep { prepLines[meeting.id] = prep }
                notify(meeting, prep: prep)
            }
            authorizationStatus { UserDefaults.standard.set($0.rawValue, forKey: "status.notificationAuthorization") }
        }
    }

    /// The meeting a call starting now belongs to, when it was reminded (CallDetector).
    func remindedMeeting(at now: Date) -> UpcomingMeeting? {
        planner.remindedMeeting(at: now)
    }

    /// The meeting's prep in one line, when the suite has something to say; asked once per
    /// reminder and waited on for at most 3 seconds, so a slow answer never holds the reminder.
    private func prepLine(_ meeting: UpcomingMeeting) async -> String? {
        let box = PrepAnswer()
        Task { @MainActor in
            if let result = await self.suite.apiGet(meeting.prepAPIPath), result.status == 200,
               let body = result.body {
                box.line = UpcomingMeeting.prepLine(from: body)
            }
            box.done = true
        }
        for _ in 0 ..< 12 where !box.done { try? await Task.sleep(nanoseconds: 250_000_000) }
        return box.done ? box.line : nil
    }

    /// The prep line the reminder for this meeting carried, for the call card that replaces it.
    func prepLine(for meeting: UpcomingMeeting) -> String? {
        prepLines[meeting.id]
    }

    /// Takes a meeting's reminder out of Notification Center: the call offer replaces it.
    func withdraw(_ meeting: UpcomingMeeting) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.identifier(meeting)])
    }

    private static func identifier(_ meeting: UpcomingMeeting) -> String {
        "meeting \(ReminderPlanner.key(meeting))"
    }

    private func updateActivity() {
        if isEnabled(), activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Meeting reminders")
        } else if !isEnabled(), let current = activity {
            ProcessInfo.processInfo.endActivity(current)
            activity = nil
        }
    }

    private func notify(_ meeting: UpcomingMeeting, prep: String?) {
        let content = UNMutableNotificationContent()
        content.title = "Take notes for “\(meeting.title)”?"
        content.sound = .default
        if let join = meeting.joinURL {
            content.body = meeting.reminderBody(prep: prep)
            content.categoryIdentifier = Self.withLink
            content.userInfo = ["path": meeting.startPath, "join": join.absoluteString]
        } else {
            content.body = meeting.reminderBody(prep: prep)
            content.categoryIdentifier = Self.withoutLink
            content.userInfo = ["path": meeting.startPath]
        }
        let request = UNNotificationRequest(identifier: Self.identifier(meeting), content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
            let outcome = error.map { "failed: \($0.localizedDescription)" } ?? "posted"
            DispatchQueue.main.async {
                UserDefaults.standard.set("\(outcome) \(meeting.id) at \(ISO8601DateFormatter().string(from: Date()))", forKey: "status.remindersLastPosted")
            }
        }
    }

    /// Says once that a new version is ready; its button (or a click) restarts into it.
    func postUpdateReady(version: String) {
        let content = UNMutableNotificationContent()
        content.title = "\(Brand.name) \(version) is ready"
        content.body = "Restart to update. Your settings and permissions stay as they are."
        content.categoryIdentifier = Self.updateCategory
        let request = UNNotificationRequest(identifier: "app-update-\(version)", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    // MARK: UNUserNotificationCenterDelegate

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // Shown even while the app is in front.
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.notification.request.content.categoryIdentifier == Self.updateCategory {
            let action = response.actionIdentifier
            DispatchQueue.main.async { [weak self] in
                // Only the button restarts; a click on the banner just shows the update.
                if action == Self.updateAction { self?.installUpdate() }
                else if action == UNNotificationDefaultActionIdentifier { self?.showUpdate() }
                completionHandler()
            }
            return
        }
        let info = response.notification.request.content.userInfo
        let path = info["path"] as? String
        // A click on the notice itself joins too; "Just take notes" doesn't.
        let joins = response.actionIdentifier != Self.notesAction
        let join = joins ? (info["join"] as? String).flatMap(URL.init(string:)) : nil
        DispatchQueue.main.async { [weak self] in
            guard let self else { return completionHandler() }
            self.suite.show()
            if let path { self.suite.open(path: path) }
            // The call opens last, so its window (browser, Zoom, Teams) ends up in front.
            if let join {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { NSWorkspace.shared.open(join) }
            }
            completionHandler()
        }
    }
}

/// A prep answer that may arrive after the reminder stopped waiting for it.
@MainActor
private final class PrepAnswer {
    var line: String?
    var done = false
}
