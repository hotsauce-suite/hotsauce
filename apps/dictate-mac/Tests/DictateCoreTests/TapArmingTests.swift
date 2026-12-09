import XCTest
@testable import DictateCore

final class TapArmingTests: XCTestCase {
    func testEscapeReachesTheAppWhenNothingIsUnderWay() {
        XCTAssertFalse(TapArming().swallowsEscape(hotkeyHeld: false))
    }

    func testEscapeIsKeptWhileRecordingCapturingOrHoldingTheKey() {
        XCTAssertTrue(TapArming(recording: true).swallowsEscape(hotkeyHeld: false))
        XCTAssertTrue(TapArming(capturing: true).swallowsEscape(hotkeyHeld: false))
        // The main thread is still starting the mic: the press is already a recording.
        XCTAssertTrue(TapArming().swallowsEscape(hotkeyHeld: true))
    }

    func testSendKeyOnlyOnceTheDictationIsAnnounced() {
        XCTAssertFalse(TapArming(recording: true).sends(isSendKey: true, repeated: false))
        XCTAssertTrue(TapArming(recording: true, sendReady: true).sends(isSendKey: true, repeated: false))
    }

    func testSendKeyIgnoresOtherKeysAndRepeats() {
        let ready = TapArming(recording: true, sendReady: true)
        XCTAssertFalse(ready.sends(isSendKey: false, repeated: false))
        XCTAssertFalse(ready.sends(isSendKey: true, repeated: true))
    }
}
