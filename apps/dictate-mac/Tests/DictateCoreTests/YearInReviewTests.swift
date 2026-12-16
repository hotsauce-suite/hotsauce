import DictateCore
import Foundation
import Testing

@Suite struct YearInReviewTests {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/New_York")!
        return c
    }

    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: 12))!
    }

    @Test func seasonRunsFromDecemberFirstToJanuaryThirtyFirst() {
        #expect(YearInReview.seasonYear(day(2026, 11, 30), calendar: calendar) == nil)
        #expect(YearInReview.seasonYear(day(2026, 12, 1), calendar: calendar) == 2026)
        #expect(YearInReview.seasonYear(day(2027, 1, 31), calendar: calendar) == 2026)
        #expect(YearInReview.seasonYear(day(2027, 2, 1), calendar: calendar) == nil)
    }

    @Test func pathNamesTheSeasonsYear() {
        #expect(YearInReview.path(on: day(2027, 1, 2), calendar: calendar) == "/meetings/recap?year=2026")
        #expect(YearInReview.path(on: day(2026, 7, 1), calendar: calendar) == "/meetings/recap")
    }
}
