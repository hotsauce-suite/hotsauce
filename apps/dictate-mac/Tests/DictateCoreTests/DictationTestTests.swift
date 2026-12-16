import XCTest
@testable import DictateCore

final class DictationTestTests: XCTestCase {
    func testEachStepBecomesAWindowEvent() {
        XCTAssertEqual(
            DictationTestEvent.pressed.script,
            #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"stage":"pressed"} }))"#
        )
        XCTAssertEqual(
            DictationTestEvent.connecting(mic: "Bose QC").script,
            #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"mic":"Bose QC","stage":"connecting"} }))"#
        )
        XCTAssertEqual(
            DictationTestEvent.listening(mic: "Logitech BRIO", ms: 250).script,
            #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"mic":"Logitech BRIO","ms":250,"stage":"listening"} }))"#
        )
        XCTAssertTrue(DictationTestEvent.text(ms: 330).script.contains(#"{"ms":330,"stage":"text"}"#))
    }

    func testNamesAndMessagesCannotBreakOutOfTheScript() {
        let script = DictationTestEvent.listening(mic: #"Bob's "mic" </script>')"#, ms: 1).script
        XCTAssertTrue(script.contains(#""mic":"Bob's \"mic\" <\/script>')""#))
        XCTAssertFalse(DictationTestEvent.failed("a\nb").script.contains("\n"))
    }

    func testSlowMicThreshold() {
        XCTAssertFalse(SlowMic.isSlow(ms: 900))
        XCTAssertTrue(SlowMic.isSlow(ms: 3_000))
    }
}
