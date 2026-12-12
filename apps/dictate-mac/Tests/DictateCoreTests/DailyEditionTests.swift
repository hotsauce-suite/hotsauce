import DictateCore
import XCTest

final class DailyEditionTests: XCTestCase {
    func testOpensTheEditionTabInLinks() {
        XCTAssertEqual(DailyEdition.title, "Daily Edition")
        XCTAssertEqual(DailyEdition.path, "/links?view=edition")
    }
}
