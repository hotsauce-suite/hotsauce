import DictateCore
import Testing

// docs/PLAN-meeting-folders.md R11.
@Suite struct MeetingFolderTests {
    @Test func theMenuItem() {
        #expect(MeetingFolder.menuTitle == "Move to Folder…")
        #expect(MeetingFolder.keyEquivalent == "M")
    }

    @Test func theScriptAsksThePageAndNothingElse() {
        #expect(MeetingFolder.openScript.contains("window.hotsauceMeetingFolder"))
        #expect(MeetingFolder.openScript.contains("offer.open()"))
    }

    @Test func onlyATrueAnswerMeansItOpened() {
        #expect(MeetingFolder.opened(true))
        #expect(!MeetingFolder.opened(false))
        #expect(!MeetingFolder.opened(nil))
        #expect(!MeetingFolder.opened("true"))
        #expect(!MeetingFolder.opened(1))
    }
}
