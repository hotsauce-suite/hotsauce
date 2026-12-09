import DictateCore
import XCTest

// docs/PLAN-meeting-folders.md R11.
final class MeetingFolderTests: XCTestCase {
    func testTheMenuItem() {
        XCTAssertEqual(MeetingFolder.menuTitle, "Move to Folder…")
        XCTAssertEqual(MeetingFolder.keyEquivalent, "M")
    }

    func testTheScriptAsksThePageAndNothingElse() {
        XCTAssertTrue(MeetingFolder.openScript.contains("window.hotsauceMeetingFolder"))
        XCTAssertTrue(MeetingFolder.openScript.contains("offer.open()"))
    }

    func testOnlyATrueAnswerMeansItOpened() {
        XCTAssertTrue(MeetingFolder.opened(true))
        XCTAssertFalse(MeetingFolder.opened(false))
        XCTAssertFalse(MeetingFolder.opened(nil))
        XCTAssertFalse(MeetingFolder.opened("true"))
        XCTAssertFalse(MeetingFolder.opened(1))
    }
}
