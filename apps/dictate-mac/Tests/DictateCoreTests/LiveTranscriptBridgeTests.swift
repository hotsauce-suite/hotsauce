import DictateCore
import Testing

/// docs/PLAN-live-transcript.md R9.
@Suite struct LiveTranscriptBridgeTests {
    @Test func menuItem() {
        #expect(LiveTranscriptBridge.menuTitle == "Show Transcript")
        #expect(LiveTranscriptBridge.keyEquivalent == "t")
    }

    @Test func scriptAsksThePage() {
        #expect(LiveTranscriptBridge.toggleScript.contains("window.hotsauceLiveTranscript"))
        #expect(LiveTranscriptBridge.toggleScript.contains("offer.toggle()"))
    }

    @Test func onlyARealTrueCounts() {
        #expect(LiveTranscriptBridge.toggled(true))
        #expect(!LiveTranscriptBridge.toggled(false))
        #expect(!LiveTranscriptBridge.toggled(nil))
        #expect(!LiveTranscriptBridge.toggled("true"))
    }
}
