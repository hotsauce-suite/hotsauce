import DictateCore
import XCTest

final class YearInReviewTests: XCTestCase {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/New_York")!
        return c
    }

    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: 12))!
    }

    func testSeasonRunsFromDecemberFirstToJanuaryFifteenth() {
        XCTAssertNil(YearInReview.seasonYear(day(2026, 11, 30), calendar: calendar))
        XCTAssertEqual(YearInReview.seasonYear(day(2026, 12, 1), calendar: calendar), 2026)
        XCTAssertEqual(YearInReview.seasonYear(day(2027, 1, 15), calendar: calendar), 2026)
        XCTAssertNil(YearInReview.seasonYear(day(2027, 1, 16), calendar: calendar))
    }

    func testPathNamesTheSeasonsYear() {
        XCTAssertEqual(YearInReview.path(on: day(2027, 1, 2), calendar: calendar), "/meetings/recap?year=2026")
        XCTAssertEqual(YearInReview.path(on: day(2026, 7, 1), calendar: calendar), "/meetings/recap")
    }
}
