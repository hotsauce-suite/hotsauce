import Foundation

/// One thing waiting on the member, from the top of Today (docs/PLAN-needs-you.md R8).
public struct NeedsYouItem: Decodable, Equatable, Sendable {
    public let key: String
    /// sign, checkin, due, form or mention.
    public let kind: String
    public let title: String
    /// One plain line saying why it is here.
    public let why: String
    /// The page that deals with it; nil when it's done elsewhere (a link in an email).
    public let url: String?

    public init(key: String, kind: String, title: String, why: String, url: String?) {
        self.key = key
        self.kind = kind
        self.title = title
        self.why = why
        self.url = url
    }
}

public struct NeedsYouReply: Decodable, Equatable, Sendable {
    public let items: [NeedsYouItem]
    public let count: Int
}

/// Needs you in the Mac app: the count on the Dock and menu bar icons, and the items at the top of
/// the menu bar menu. Asked for with the notifications check, every 30 seconds.
public enum NeedsYou {
    /// Items the menu bar menu lists; the rest are a click away on Today.
    public static let menuLimit = 8
    /// The longest title a menu line shows.
    public static let titleLimit = 60
    /// Where the menu's "Open Today" goes.
    public static let todayPath = "/today"
    /// Settings key for the count's switch in This Mac; on unless turned off.
    public static let countKey = "needsYouCount"

    /// The member's own calendar date decides what is due today; their zone, how many workdays a
    /// wait has run (docs/PLAN-waiting.md).
    public static func path(now: Date = Date(), calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: now)
        let date = String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
        let zone = calendar.timeZone.identifier.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "_-/"))) ?? "UTC"
        return "/api/needs-you?date=\(date)&zone=\(zone)"
    }

    public static func decode(_ data: Data) -> NeedsYouReply? {
        try? JSONDecoder().decode(NeedsYouReply.self, from: data)
    }

    /// The Dock's badge: none at zero, and never wider than "99+".
    public static func badge(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count > 99 ? "99+" : String(count)
    }

    /// One menu line: what it is, then its title.
    public static func menuTitle(_ item: NeedsYouItem) -> String {
        let title = item.title.count > titleLimit ? String(item.title.prefix(titleLimit - 1)) + "…" : item.title
        return "\(label(item.kind)): \(title)"
    }

    /// A click opens the item's page in the window, when it's a path on the suite; else Today.
    public static func page(_ item: NeedsYouItem) -> String {
        guard let url = item.url, url.hasPrefix("/"), !url.hasPrefix("//"), !url.contains("\\") else {
            return todayPath
        }
        return url
    }

    /// The heading over the items: "Needs you (3)".
    public static func heading(_ count: Int) -> String {
        count > 0 ? "Needs you (\(count))" : "Nothing needs you right now"
    }

    static func label(_ kind: String) -> String {
        switch kind {
        case "sign": return "Sign"
        case "checkin": return "Check-in"
        case "due": return "Task"
        case "form": return "Answers"
        case "mention": return "Mention"
        case "waiting": return "Waiting"
        default: return "Item"
        }
    }
}
