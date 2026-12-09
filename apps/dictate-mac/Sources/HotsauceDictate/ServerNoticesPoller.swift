import AppKit
import DictateCore
import UserNotifications

/// The suite's notifications (Briefcast, mentions, check-ins, task reminders) shown by the app
/// itself, so a click opens the page in its window rather than a browser tab
/// (docs/PLAN-mac-notifications.md). Every 30 seconds it asks the suite, through the signed-in
/// page; each ask also tells the suite the app is running, so this Mac's browser stops showing the
/// same notifications. It asks only while macOS lets the app show notifications: otherwise the
/// browser keeps them. Clicks go through `Reminders`, the notification delegate.
@MainActor
final class ServerNoticesPoller {
    private let suite: SuiteWindow
    /// Whether the app's own meeting reminders are on (Reminders.swift): then the suite sends none.
    private let ownMeetings: () -> Bool
    private var timer: Timer?
    private var running = false
    /// Keeps App Nap from stretching the 30 s check past the 90 s the server counts the app running.
    private var activity: NSObjectProtocol?

    init(suite: SuiteWindow, ownMeetings: @escaping () -> Bool) {
        self.suite = suite
        self.ownMeetings = ownMeetings
    }

    func start() {
        if activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Notifications")
        }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: ServerNotices.interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.check() }
        }
        // Not at once: the page needs a moment to load and sign in.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.check() }
    }

    func check() {
        guard !running, let server = suite.server else { return }
        running = true
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                guard allowed else {
                    self.running = false
                    return
                }
                Task { @MainActor in
                    defer { self.running = false }
                    await self.fetch(server: server)
                }
            }
        }
    }

    private func fetch(server: URL) async {
        let key = ServerNotices.cursorKey(server: server)
        let saved = UserDefaults.standard.object(forKey: key) as? NSNumber
        guard let result = await suite.apiGet(ServerNotices.path(after: saved?.int64Value, ownMeetings: ownMeetings())),
              result.status == 200, let body = result.body,
              let reply = ServerNotices.decode(body)
        else { return }
        UserDefaults.standard.set(NSNumber(value: reply.cursor), forKey: key)
        UserDefaults.standard.set(Date(), forKey: "status.noticesLastChecked")
        for notice in reply.notices { post(notice) }
    }

    private func post(_ notice: ServerNotice) {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.userInfo = ["path": ServerNotices.page(notice)]
        let request = UNNotificationRequest(identifier: ServerNotices.identifier(notice), content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }
}
