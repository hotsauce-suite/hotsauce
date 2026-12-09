import Foundation

/// A notification the suite sends its members (Briefcast, mentions, check-ins, task reminders),
/// which the Mac app shows itself while it runs, so a click opens the app rather than a browser
/// (docs/PLAN-mac-notifications.md).
public struct ServerNotice: Decodable, Equatable, Sendable {
    public let id: Int64
    public let title: String
    public let body: String
    /// The page it is about, on the suite.
    public let url: String
    /// One notification per tag: a newer one replaces it.
    public let tag: String

    public init(id: Int64, title: String, body: String, url: String, tag: String) {
        self.id = id
        self.title = title
        self.body = body
        self.url = url
        self.tag = tag
    }
}

public struct ServerNoticesReply: Decodable, Equatable, Sendable {
    /// Where the next check starts.
    public let cursor: Int64
    public let notices: [ServerNotice]
}

public enum ServerNotices {
    /// How often the app checks; the server counts it running for 90 seconds after each check.
    public static let interval: TimeInterval = 30

    /// The check, from the last cursor; without one, the server only says where to start.
    /// `ownMeetings`: the app makes its own meeting reminders, so the suite sends none.
    public static func path(after cursor: Int64?, ownMeetings: Bool = false) -> String {
        var query: [String] = []
        if let cursor { query.append("after=\(cursor)") }
        if ownMeetings { query.append("own=meetings") }
        return "/api/desktop/notifications" + (query.isEmpty ? "" : "?" + query.joined(separator: "&"))
    }

    public static func decode(_ data: Data) -> ServerNoticesReply? {
        try? JSONDecoder().decode(ServerNoticesReply.self, from: data)
    }

    /// The page a click opens in the window: the notice's own, when it's a path on the suite.
    public static func page(_ notice: ServerNotice) -> String {
        let url = notice.url
        return url.hasPrefix("/") && !url.hasPrefix("//") && !url.contains("\\") ? url : "/"
    }

    /// Notification Center's id for it: a repeat of a tag replaces the earlier one.
    public static func identifier(_ notice: ServerNotice) -> String {
        "server \(notice.tag)"
    }

    /// Where the cursor is kept: one per workspace, so another workspace's never skips one.
    public static func cursorKey(server: URL) -> String {
        "notices.cursor.\(server.host?.lowercased() ?? server.absoluteString)"
    }
}
