import Foundation

/// A calendar event as `GET /api/calendar/upcoming` returns it (the fields reminders need).
public struct UpcomingMeeting: Decodable, Equatable, Sendable {
    public struct Attendee: Decodable, Equatable, Sendable {
        public let email: String
    }

    public let id: String
    public let title: String
    public let start: Date
    public let end: Date?
    public let attendees: [Attendee]
    /// The event's video call link (Meet, Zoom, Teams...), when it has one.
    public let meetLink: String?

    public init(id: String, title: String, start: Date, end: Date? = nil, attendees: [Attendee], meetLink: String? = nil) {
        self.id = id
        self.title = title
        self.start = start
        self.end = end
        self.attendees = attendees
        self.meetLink = meetLink
    }

    /// The event's title trimmed for display, falling back when an invite has a blank title.
    public var displayTitle: String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Upcoming meeting" : trimmed
    }

    /// The call to join from the reminder: only a web link, never another kind of URL a calendar
    /// invite could carry (a file, an app scheme).
    public var joinURL: URL? {
        guard let text = meetLink?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http", url.host?.isEmpty == false
        else { return nil }
        return url
    }

    /// Friendly call service name inferred strictly from `joinURL`'s host, when recognised.
    public var callServiceName: String? {
        guard let host = joinURL?.host?.lowercased() else { return nil }
        func matches(_ domain: String) -> Bool {
            host == domain || host.hasSuffix("." + domain)
        }
        if matches("meet.google.com") { return "Google Meet" }
        if matches("zoom.us") || matches("zoom.com") { return "Zoom" }
        if matches("teams.microsoft.com") || matches("teams.live.com") { return "Microsoft Teams" }
        if matches("webex.com") { return "Webex" }
        if matches("whereby.com") { return "Whereby" }
        if matches("slack.com") { return "Slack" }
        if matches("discord.gg") || matches("discord.com") { return "Discord" }
        return nil
    }

    /// Subtitle for the proactive reminder card: when it starts, plus the call service if known.
    public var reminderSubtitle: String {
        if let service = callServiceName { return "Starts in 1 min · \(service)" }
        return "Starts in 1 min"
    }

    /// What tells this meeting from another in a list: its call service, or that it has no link.
    public var choiceDetail: String { callServiceName ?? (hasCallLink ? "Call link" : "No call link") }

    /// Whether a call window's title shows this meeting: its Google Meet code, or its name.
    func isNamed(inCallWindow title: String) -> Bool {
        let shown = title.lowercased()
        if let url = joinURL, url.host?.lowercased() == "meet.google.com" {
            let code = url.lastPathComponent.lowercased()
            if code.count >= 10, shown.contains(code) { return true }
        }
        // The name must be all the window says, beside the service's and browser's own words: "Sync"
        // isn't the call titled "Design sync", and "Meeting" isn't named by "Zoom Meeting".
        let name = Self.words(title: displayTitle)
        guard !name.allSatisfy(Self.serviceWords.contains) else { return false }
        let window = Self.words(title: shown)
        guard name.count <= window.count else { return false }
        return (0 ... window.count - name.count).contains { at in
            Array(window[at ..< at + name.count]) == name
                && (window[..<at] + window[(at + name.count)...]).allSatisfy(Self.serviceWords.contains)
        }
    }

    /// Words a call window shows whatever the meeting is called.
    private static let serviceWords: Set<String> = [
        "meet", "google", "zoom", "microsoft", "teams", "webex", "whereby", "meeting", "meetings", "call",
        "workplace", "chrome", "safari", "edge", "arc", "firefox", "brave",
    ]

    private static func words(title: String) -> [String] {
        title.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
    }

    /// The server's JSON array; ISO timestamps with or without milliseconds.
    public static func decodeList(_ data: Data) throws -> [UpcomingMeeting] {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            let precise = ISO8601DateFormatter()
            precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = precise.date(from: text) ?? ISO8601DateFormatter().date(from: text) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not an ISO timestamp: \(text)"))
        }
        return try decoder.decode([UpcomingMeeting].self, from: data)
    }

    /// Start for this event, filled in and waiting for the member to press Start.
    public var pagePath: String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=+#?/")
        return "/meetings/start?event=" + (id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id)
    }

    /// The page a reminder opens: Start for this event, which starts taking notes at once because
    /// the member chose to from the reminder.
    public var startPath: String { pagePath + "&via=mac-reminder" }

    /// The page the call notice opens when the call is this meeting: Start for the event, which
    /// starts at once and ends with the call.
    public func callStartPath(app: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=+#?/")
        return pagePath + "&via=mac-call&app=" + (app.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")
    }

    /// The suite's prep for this meeting (docs/PLAN-meeting-prep.md R11): `GET /api/calendar/prep`.
    public var prepAPIPath: String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=+#?/:")
        let at = ISO8601DateFormatter().string(from: start)
        return "/api/calendar/prep?event=" + (id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id)
            + "&at=" + (at.addingPercentEncoding(withAllowedCharacters: allowed) ?? at)
    }

    /// The prep's one line from the server's answer, read strictly: a string `line`, trimmed, on
    /// one line, at most 200 characters. Nil when there is none or the answer isn't one.
    public static func prepLine(from data: Data) -> String? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let line = object["line"] as? String
        else { return nil }
        let flat = line.components(separatedBy: .newlines).joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !flat.isEmpty else { return nil }
        return flat.count > 200 ? String(flat.prefix(199)) + "…" : flat
    }

    /// The reminder's text: when it starts and what a click does, then the prep line if any.
    public func reminderBody(prep: String?) -> String {
        let base = joinURL != nil
            ? "It starts in about a minute. Click to join the call and take notes."
            : "It starts in about a minute. Click to take notes."
        guard let prep, !prep.isEmpty else { return base }
        return base + "\n" + prep
    }

    /// Whether the event has a call link of any kind, as the server's web push counts it.
    public var hasCallLink: Bool {
        meetLink?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }
}

/// Which reminded meeting a call belongs to (docs/PLAN-right-meeting.md).
public enum CallMatch: Equatable, Sendable {
    /// No reminded meeting is on: just a call.
    case none
    case one(UpcomingMeeting)
    /// Several start together and nothing tells them apart: the member picks.
    case choose([UpcomingMeeting])
}

/// The rule of the server's web push reminders (meetings/reminders/reminders.ts): a meeting with
/// attendees or a call link (a focus block has neither), starting within the next 90 seconds, reminded once per event and start time (a
/// moved meeting is reminded again at its new time).
public struct ReminderPlanner {
    public static let lead: TimeInterval = 90
    /// How far ahead to ask the server: a little more than the lead, so a pass that runs late
    /// still sees the meeting.
    public static let lookahead: TimeInterval = 5 * 60

    /// Reminded meetings by key, with their start, so old ones can be forgotten.
    public private(set) var sent: [String: Date] = [:]
    /// The reminded meetings themselves, so a call that starts can be matched to one.
    private var reminded: [String: UpcomingMeeting] = [:]
    /// Reminded meetings the member already accepted on the proactive card, keyed by `key(_:)`.
    private var accepted: [String: Date] = [:]
    /// Reminded meetings withdrawn by call detection (so an in-flight prep fetch can't overwrite it).
    private var withdrawn: Set<String> = []

    /// How long after accepting a proactive reminder card call detection skips re-offering it,
    /// covering the seconds while the browser opens and the recording page finishes starting.
    public static let acceptGrace: TimeInterval = 90
    /// A call this long before a reminded meeting's start counts as that meeting (people join early).
    public static let joinEarly: TimeInterval = 5 * 60
    /// A meeting with no end on the invite counts as this long.
    public static let assumedLength: TimeInterval = 30 * 60
    /// Meetings starting at most this far apart start together: neither is the likelier one.
    public static let together: TimeInterval = 60

    public init() {}

    public static func key(_ meeting: UpcomingMeeting) -> String {
        "\(meeting.id) \(Int(meeting.start.timeIntervalSince1970))"
    }

    /// Records that the member clicked the proactive reminder for `meeting` so call detection
    /// doesn't immediately pop up a duplicate offer while the call and recording start.
    public mutating func markAccepted(_ meeting: UpcomingMeeting, at now: Date) {
        accepted[Self.key(meeting)] = now
        accepted = accepted.filter { now.timeIntervalSince($0.value) < Self.acceptGrace }
    }

    /// Whether `meeting` was accepted on the proactive card within `acceptGrace`.
    public func wasRecentlyAccepted(_ meeting: UpcomingMeeting, at now: Date) -> Bool {
        guard let at = accepted[Self.key(meeting)] else { return false }
        let elapsed = now.timeIntervalSince(at)
        return elapsed >= 0 && elapsed < Self.acceptGrace
    }

    /// Marks `meeting` as withdrawn (e.g. call detection took over or recording already started)
    /// so an in-flight prep lookup cannot show a stale proactive card over the active-call offer.
    public mutating func markWithdrawn(_ meeting: UpcomingMeeting) {
        withdrawn.insert(Self.key(meeting))
    }

    /// Whether `meeting` was withdrawn since it became due.
    public func wasWithdrawn(_ meeting: UpcomingMeeting) -> Bool {
        withdrawn.contains(Self.key(meeting))
    }

    /// The meetings to remind now when reminders are still enabled; returns nothing without
    /// marking meetings sent if the member turned reminders off while a check was in flight.
    public mutating func due(_ meetings: [UpcomingMeeting], enabled: Bool, now: Date) -> [UpcomingMeeting] {
        guard enabled else { return [] }
        return due(meetings, now: now)
    }

    /// The meetings to remind now; each is remembered so it isn't reminded twice.
    public mutating func due(_ meetings: [UpcomingMeeting], now: Date) -> [UpcomingMeeting] {
        let due = meetings.filter { meeting in
            (!meeting.attendees.isEmpty || meeting.hasCallLink)
                && meeting.start > now
                && meeting.start <= now.addingTimeInterval(Self.lead)
                && sent[Self.key(meeting)] == nil
        }
        for meeting in due {
            sent[Self.key(meeting)] = meeting.start
            reminded[Self.key(meeting)] = meeting
        }
        // Meetings that started over an hour ago can't be due again; forget them.
        sent = sent.filter { $0.value > now.addingTimeInterval(-3_600) }
        reminded = reminded.filter { sent[$0.key] != nil }
        withdrawn = withdrawn.filter { sent[$0] != nil }
        return due
    }

    /// The meeting a call starting `now` belongs to. One the member just accepted wins, then one
    /// the call's own window names, then the one starting nearest `now`. When several of those
    /// start together, or the window names an earlier one (its tab can outlast the call), the
    /// member has to say which: guessing files the notes under the wrong one.
    public func match(at now: Date, windowTitles: [String] = []) -> CallMatch {
        let current = remindedMeetings(at: now)
        guard let nearest = current.first else { return .none }
        if let accepted = current.first(where: { wasRecentlyAccepted($0, at: now) }) { return .one(accepted) }
        // Only a call's own window counts: a calendar or email tab can show a meeting's name too.
        let calls = windowTitles.filter { MicApps.isSureService(MicApps.callName(windowTitles: [$0], browser: "")) }
        let named = current.filter { meeting in calls.contains { meeting.isNamed(inCallWindow: $0) } }
        let tied = current.filter { abs($0.start.timeIntervalSince(nearest.start)) <= Self.together }
        if named.count == 1 {
            return tied.contains(named[0]) ? .one(named[0]) : .choose(tied + named)
        }
        return tied.count == 1 ? .one(nearest) : .choose(tied)
    }

    /// The reminded meeting nearest `now`, when one is on.
    public func remindedMeeting(at now: Date) -> UpcomingMeeting? {
        remindedMeetings(at: now).first
    }

    /// The reminded meetings a call starting `now` could belong to: from a few minutes before
    /// their start to their end, nearest start first (by name when they start together).
    public func remindedMeetings(at now: Date) -> [UpcomingMeeting] {
        reminded.values
            .filter { meeting in
                let end = meeting.end ?? meeting.start.addingTimeInterval(Self.assumedLength)
                return now >= meeting.start.addingTimeInterval(-Self.joinEarly) && now <= end
            }
            .sorted { a, b in
                let near = (abs(a.start.timeIntervalSince(now)), abs(b.start.timeIntervalSince(now)))
                if near.0 != near.1 { return near.0 < near.1 }
                return (a.displayTitle, a.id) < (b.displayTitle, b.id)
            }
    }
}

/// Tag-matching rule for the shared floating offer card so one caller never dismisses another's card.
public enum OfferTag {
    public static func shouldHide(current: String?, requested: String?) -> Bool {
        guard let current else { return false }
        guard let requested else { return true }
        return current == requested
    }
}
