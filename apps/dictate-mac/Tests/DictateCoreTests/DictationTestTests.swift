import Testing
@testable import DictateCore

@Suite struct DictationTestTests {
    @Test func eachStepBecomesAWindowEvent() {
        #expect(
            DictationTestEvent.pressed.script
                == #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"stage":"pressed"} }))"#
        )
        #expect(
            DictationTestEvent.connecting(mic: "Bose QC").script
                == #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"mic":"Bose QC","stage":"connecting"} }))"#
        )
        #expect(
            DictationTestEvent.listening(mic: "Logitech BRIO", ms: 250).script
                == #"window.dispatchEvent(new CustomEvent('hotsauce:dictation-test', { detail: {"mic":"Logitech BRIO","ms":250,"stage":"listening"} }))"#
        )
        #expect(DictationTestEvent.text(ms: 330).script.contains(#"{"ms":330,"stage":"text"}"#))
    }

    @Test func namesAndMessagesCannotBreakOutOfTheScript() {
        let script = DictationTestEvent.listening(mic: #"Bob's "mic" </script>')"#, ms: 1).script
        #expect(script.contains(#""mic":"Bob's \"mic\" <\/script>')""#))
        #expect(!DictationTestEvent.failed("a\nb").script.contains("\n"))
    }

    @Test func slowMicThreshold() {
        #expect(!SlowMic.isSlow(ms: 900))
        #expect(SlowMic.isSlow(ms: 3_000))
    }
}
