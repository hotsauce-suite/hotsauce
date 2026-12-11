import DictateCore
import XCTest

/// docs/PLAN-live-transcript.md R9.
final class LiveTranscriptBridgeTests: XCTestCase {
    func testMenuItem() {
        XCTAssertEqual(LiveTranscriptBridge.menuTitle, "Show Transcript")
        XCTAssertEqual(LiveTranscriptBridge.keyEquivalent, "t")
    }

    func testScriptAsksThePage() {
        XCTAssertTrue(LiveTranscriptBridge.toggleScript.contains("window.hotsauceLiveTranscript"))
        XCTAssertTrue(LiveTranscriptBridge.toggleScript.contains("offer.toggle()"))
    }

    func testOnlyARealTrueCounts() {
        XCTAssertTrue(LiveTranscriptBridge.toggled(true))
        XCTAssertFalse(LiveTranscriptBridge.toggled(false))
        XCTAssertFalse(LiveTranscriptBridge.toggled(nil))
        XCTAssertFalse(LiveTranscriptBridge.toggled("true"))
    }
}
