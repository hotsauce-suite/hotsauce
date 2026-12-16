import Testing
@testable import DictateCore

@Suite struct TapArmingTests {
    @Test func escapeReachesTheAppWhenNothingIsUnderWay() {
        #expect(!TapArming().swallowsEscape(hotkeyHeld: false))
    }

    @Test func escapeIsKeptWhileRecordingCapturingOrHoldingTheKey() {
        #expect(TapArming(recording: true).swallowsEscape(hotkeyHeld: false))
        #expect(TapArming(capturing: true).swallowsEscape(hotkeyHeld: false))
        // The main thread is still starting the mic: the press is already a recording.
        #expect(TapArming().swallowsEscape(hotkeyHeld: true))
    }

    @Test func sendKeyOnlyOnceTheDictationIsAnnounced() {
        #expect(!TapArming(recording: true).sends(isSendKey: true, repeated: false))
        #expect(TapArming(recording: true, sendReady: true).sends(isSendKey: true, repeated: false))
    }

    @Test func sendKeyIgnoresOtherKeysAndRepeats() {
        let ready = TapArming(recording: true, sendReady: true)
        #expect(!ready.sends(isSendKey: false, repeated: false))
        #expect(!ready.sends(isSendKey: true, repeated: true))
    }
}
