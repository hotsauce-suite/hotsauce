import Foundation

/// Year in review in the Mac app (docs/PLAN-year-in-review.md R12): the page it opens, and when
/// the Dock menu offers it, the same season as the web's Today banner.
public enum YearInReview {
    public static let title = "Year in Review"
    public static let basePath = "/meetings/recap"

    /// This year from December 1, last year until January 15, otherwise nil.
    public static func seasonYear(_ date: Date, calendar: Calendar = .current) -> Int? {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        guard let year = parts.year, let month = parts.month, let day = parts.day else { return nil }
        if month == 12 { return year }
        if month == 1 && day <= 15 { return year - 1 }
        return nil
    }

    /// The page for the season's year, or the current year's page out of season.
    public static func path(on date: Date, calendar: Calendar = .current) -> String {
        guard let year = seasonYear(date, calendar: calendar) else { return basePath }
        return "\(basePath)?year=\(year)"
    }
}
