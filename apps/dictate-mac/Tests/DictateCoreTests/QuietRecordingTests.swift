import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-polish.md, R11 to R13.

@Suite struct QuietRecordingTests {
    @Test func aRoomWithNobodyTalkingHeardNothing() {
        var quiet = QuietRecording()
        #expect(quiet.heardNothing)
        for level: Float in [0, 0.001, 0.003, 0.0049] { quiet.push(level: level) }
        #expect(quiet.heardNothing)
        quiet.push(level: 0.02)
        #expect(!quiet.heardNothing)
        quiet.push(level: 0)
        #expect(!quiet.heardNothing)
    }

    @Test func warnsOnlyForTheBuiltInMicWithTheLidClosed() {
        #expect(QuietRecording.lidWarning(lidClosed: true, builtIn: true))
        #expect(!QuietRecording.lidWarning(lidClosed: true, builtIn: false))
        #expect(!QuietRecording.lidWarning(lidClosed: false, builtIn: true))
    }

    @Test func silentDictationsAreLeftOutOfTheHistoryAndNumbers() {
        let now = Date()
        let spoken = DictationRecord(date: now, text: "Send the deck", cleaned: true, appName: "Slack", appBundle: "com.tinyspeck.slackmacgap", audioMs: 2_000)
        let silent = DictationRecord(date: now.addingTimeInterval(-60), text: "…", cleaned: false, appName: "Slack", appBundle: "com.tinyspeck.slackmacgap", audioMs: 4_000)
        #expect(silent.isSilent)
        #expect(!spoken.isSilent)
        #expect([spoken, silent].heard == [spoken])
        let reply = DictationsReply.build(records: [spoken, silent], range: .all, search: "", now: now)
        #expect(reply["total"] as? Int == 1)
        #expect((reply["records"] as? [[String: Any]])?.count == 1)
        let stats = reply["stats"] as? [String: Any]
        #expect(stats?["dictations"] as? Int == 1)
        #expect(stats?["totalWords"] as? Int == 3)
    }
}
