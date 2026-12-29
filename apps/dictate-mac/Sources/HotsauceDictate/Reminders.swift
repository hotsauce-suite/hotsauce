import AppKit
import DictateCore
import UserNotifications

/// Proactive meeting reminders: every 30 seconds, the member's upcoming meetings from the suite's
/// calendar API (asked through the signed-in page, so no other credential is needed), shown on the
/// shared floating top-right `CallOffer` card a minute before each meeting with attendees or a call
/// link. When there is a call link, "Join & take notes" starts recording and opens the link in the
/// browser/call app while "Notes only" starts recording only. Also acts as the app's
/// `UNUserNotificationCenterDelegate` for update alerts, server notices, and call-end alerts.
@MainActor
final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    private let suite: SuiteWindow
    private let offer: CallOffer
    private let isEnabled: () -> Bool
    private var planner = ReminderPlanner()
    private var timer: Timer?
    private var running = false
    /// Tag of the proactive reminder card currently presented, if any.
    private var shownTag: String?
    /// The meetings that card is about: more than one when they start together.
    private var shownMeetings: [UpcomingMeeting] = []
    /// Keeps App Nap from stretching the 30 s check past the 90 s lead while no window is seen.
    private var activity: NSObjectProtocol?
    private static let tick: TimeInterval = 30
    /// Each reminded meeting's prep line, by meeting id, for the call card (PLAN-meeting-prep R11).
    private var prepLines: [String: String] = [:]

    init(suite: SuiteWindow, offer: CallOffer, isEnabled: @escaping () -> Bool) {
        self.suite = suite
        self.offer = offer
        self.isEnabled = isEnabled
        super.init()
    }

    nonisolated private static let updateCategory = "app-update"
    nonisolated private static let updateAction = "update"
    /// "Restart to update" on the update notification (docs/PLAN-mac-self-update.md U10).
    var installUpdate: () -> Void = {}
    /// A click on the update notification itself: Settings → Apps, no restart.
    var showUpdate: () -> Void = {}

    func start() {
        UNUserNotificationCenter.current().delegate = self
        UNUserNotificationCenter.current().setNotificationCategories([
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
        guard isEnabled() else {
            if let tag = shownTag {
                offer.hide(ifTag: tag)
                shownTag = nil
            }
            return
        }
        guard !running else { return }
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
            let due = planner.due(meetings, enabled: isEnabled(), now: now)
            defer {
                authorizationStatus { UserDefaults.standard.set($0.rawValue, forKey: "status.notificationAuthorization") }
            }
            // One card for all of them: a card each would replace the one before it, leaving only
            // the last meeting to click (docs/PLAN-right-meeting.md). That includes a meeting whose
            // card is still up from the check before.
            let together = due.isEmpty ? [] : waiting(at: now) + due
            if together.count > 1 {
                notifyTogether(together)
                for meeting in due {
                    if let prep = await prepLine(meeting) { prepLines[meeting.id] = prep }
                }
                return
            }
            for meeting in due {
                let prep = await prepLine(meeting)
                if let prep { prepLines[meeting.id] = prep }
                guard isEnabled() else { return }
                guard !planner.wasWithdrawn(meeting) else { continue }
                notify(meeting, prep: prep)
            }
        }
    }

    /// The meetings on a reminder card that is still up, until they start.
    private func waiting(at now: Date) -> [UpcomingMeeting] {
        guard let tag = shownTag, offer.isShowing(tag: tag) else { return [] }
        return shownMeetings.filter { $0.start > now }
    }

    /// The meeting a call starting now belongs to, when it was reminded (CallDetector).
    func match(at now: Date, windowTitles: [String]) -> CallMatch {
        planner.match(at: now, windowTitles: windowTitles)
    }

    /// Every reminded meeting on now: once a recording runs, none of them has anything to offer.
    func remindedMeetings(at now: Date) -> [UpcomingMeeting] {
        planner.remindedMeetings(at: now)
    }

    /// Whether the member just accepted the proactive card for `meeting`, so call detection skips
    /// popping a duplicate offer while the browser opens and recording finishes starting.
    func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool {
        planner.wasRecentlyAccepted(meeting, at: now)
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

    /// Hides a meeting's proactive reminder card when call detection takes over or recording is running.
    func withdraw(_ meeting: UpcomingMeeting) {
        planner.markWithdrawn(meeting)
        guard let tag = shownTag, shownMeetings.contains(where: { ReminderPlanner.key($0) == ReminderPlanner.key(meeting) }) else { return }
        shownTag = nil
        offer.hide(ifTag: tag)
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

    /// Meetings that start together share one card with a button each.
    private func notifyTogether(_ meetings: [UpcomingMeeting]) {
        let tag = meetings.map { Self.identifier($0) }.joined(separator: " ")
        shownTag = tag
        shownMeetings = meetings
        offer.choose(
            title: "\(meetings.count) meetings are about to start",
            subtitle: "Which one are you joining?" + CallOffer.unlisted(meetings.count - CallOffer.mostChoices),
            choices: meetings.map { meeting in
                CallOffer.Choice(
                    title: meeting.displayTitle,
                    detail: meeting.choiceDetail,
                    label: meeting.joinURL == nil ? "Take notes" : "Join & take notes",
                    action: { [weak self] in self?.accept(meeting, tag: tag, join: meeting.joinURL) },
                    notesOnly: meeting.joinURL == nil
                        ? nil : { [weak self] in self?.accept(meeting, tag: tag, join: nil) }
                )
            },
            showFor: CallOffer.reminderShowFor,
            tag: tag
        )
        recordShown(meetings.map(\.id).joined(separator: ", "))
    }

    private func accept(_ meeting: UpcomingMeeting, tag: String, join: URL?) {
        planner.markAccepted(meeting, at: Date())
        if shownTag == tag { shownTag = nil }
        openNotes(path: meeting.startPath, join: join)
    }

    private func notify(_ meeting: UpcomingMeeting, prep: String?) {
        let tag = Self.identifier(meeting)
        shownTag = tag
        shownMeetings = [meeting]
        if let join = meeting.joinURL {
            offer.show(
                title: meeting.displayTitle,
                subtitle: meeting.reminderSubtitle,
                detail: prep,
                primaryLabel: "Join & take notes",
                secondaryLabel: "Notes only",
                showFor: CallOffer.reminderShowFor,
                tag: tag,
                primaryAction: { [weak self] in
                    guard let self else { return }
                    self.planner.markAccepted(meeting, at: Date())
                    if self.shownTag == tag { self.shownTag = nil }
                    self.openNotes(path: meeting.startPath, join: join)
                },
                secondaryAction: { [weak self] in
                    guard let self else { return }
                    self.planner.markAccepted(meeting, at: Date())
                    if self.shownTag == tag { self.shownTag = nil }
                    self.openNotes(path: meeting.startPath, join: nil)
                }
            )
        } else {
            offer.show(
                title: meeting.displayTitle,
                subtitle: meeting.reminderSubtitle,
                detail: prep,
                primaryLabel: "Take notes",
                secondaryLabel: nil,
                showFor: CallOffer.reminderShowFor,
                tag: tag,
                primaryAction: { [weak self] in
                    guard let self else { return }
                    self.planner.markAccepted(meeting, at: Date())
                    if self.shownTag == tag { self.shownTag = nil }
                    self.openNotes(path: meeting.startPath, join: nil)
                }
            )
        }
        recordShown(meeting.id)
    }

    private func recordShown(_ ids: String) {
        // "shown" alone can't tell a card on screen from one hidden with the app (Dec 18).
        UserDefaults.standard.set(
            "shown \(ids) at \(ISO8601DateFormatter().string(from: Date())) visible=\(offer.isShowing) appHidden=\(NSApp.isHidden)",
            forKey: "status.remindersLastPosted"
        )
    }

    private func openNotes(path: String, join: URL?) {
        suite.show()
        suite.open(path: path)
        // The call opens last, so its window (browser, Zoom, Teams) ends up in front.
        if let join {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { NSWorkspace.shared.open(join) }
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
        let join = (info["join"] as? String).flatMap(URL.init(string:))
        DispatchQueue.main.async { [weak self] in
            guard let self else { return completionHandler() }
            self.suite.show()
            if let path { self.suite.open(path: path) }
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
