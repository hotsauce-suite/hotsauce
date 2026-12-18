import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-polish.md, R14 and R15.

@Suite struct DictateLinkTests {
    private func url(_ s: String) -> URL { URL(string: s)! }

    @Test func readsTheFourLinks() {
        #expect(DictateLink.parse(url("hotsauce://dictate/start")) == .start)
        #expect(DictateLink.parse(url("hotsauce://dictate/stop")) == .stop)
        #expect(DictateLink.parse(url("hotsauce://dictate/toggle")) == .toggle)
        #expect(DictateLink.parse(url("HOTSAUCE://Dictate/Cancel")) == .cancel)
        #expect(DictateLink.parse(url("hotsauce:///dictate/start")) == .start)
        #expect(DictateLink.parse(url("\(Brand.urlScheme)://dictate/start")) == .start)
    }

    @Test func leavesOtherLinksAlone() {
        #expect(DictateLink.parse(url("hotsauce://dictate")) == nil) // the Dictate page
        #expect(DictateLink.parse(url("hotsauce://dictate/mac")) == nil)
        #expect(DictateLink.parse(url("hotsauce://dictate/start/now")) == nil)
        #expect(DictateLink.parse(url("hotsauce://docs/start")) == nil)
        #expect(DictateLink.parse(url("https://example.com/dictate/start")) == nil)
    }

    @Test func otherHotsauceLinksOpenAsBefore() {
        let normal = DictateLink.normalized(url("hotsauce://meetings/x?y=1"))
        #expect(SuiteRouter.deepLinkPath(normal) == "/meetings/x?y=1")
        #expect(DictateLink.normalized(url("https://example.com")) == url("https://example.com"))
    }

    @Test func startIsHandsFreeAndStopFinishes() {
        var m = HotkeyStateMachine()
        #expect(m.link(.stop) == .none)
        #expect(m.link(.cancel) == .none)
        #expect(m.link(.start) == .start)
        #expect(m.state == .handsFree)
        #expect(m.link(.start) == .none) // already listening
        #expect(m.otherKeyDown() == .none) // typing doesn't end it
        #expect(m.link(.stop) == .finish)
        #expect(m.state == .idle)
    }

    @Test func toggleAndCancel() {
        var m = HotkeyStateMachine()
        #expect(m.link(.toggle) == .start)
        #expect(m.link(.toggle) == .finish)
        #expect(m.link(.toggle) == .start)
        #expect(m.link(.cancel) == .cancel)
        #expect(!m.isRecording)
    }

    @Test func aSideButtonCanBeTheKey() throws {
        #expect(MouseButton.off.buttonNumber == nil)
        #expect(!MouseButton.off.matches(buttonNumber: 3))
        #expect(MouseButton.back.matches(buttonNumber: 3))
        #expect(MouseButton.forward.matches(buttonNumber: 4))
        #expect(!MouseButton.forward.matches(buttonNumber: 2)) // the middle button stays itself
        let defaults = try #require(UserDefaults(suiteName: "mouse-\(UUID())"))
        #expect(MouseButton.saved(defaults) == .off)
        MouseButton.save(.forward, in: defaults)
        #expect(MouseButton.saved(defaults) == .forward)
        #expect(MacSettingsBridge.parse(["type": "set", "key": "mouseButton", "value": "back"]) == .set(.mouseButton(.back)))
        #expect(MacSettingsBridge.parse(["type": "set", "key": "mouseButton", "value": "middle"]) == nil)
        var snapshot = MacSettingsBridge.Snapshot(
            hotkey: .fn, mode: .clean, edgeGlow: true, meetingReminders: false, offerCallNotes: true, callNotesSupported: false,
            openAtLogin: false, showInMenuBar: true, menuBarIconHidden: false, historyDays: 30,
            microphoneChoice: nil, microphones: [],
            microphone: true, accessibility: true, location: true, notifications: .on, connected: true, account: nil
        )
        #expect(snapshot.reply["mouseButton"] as? String == "off")
        snapshot.mouseButton = .back
        #expect(snapshot.reply["mouseButton"] as? String == "back")
    }

    @Test func theDictationKeyEndsALinkDictation() {
        var m = HotkeyStateMachine()
        _ = m.link(.start)
        #expect(m.keyDown(at: 5) == .finish)
    }

    @Test func pauseLinkTogglesHandsFreeAndAllowsStopOrCancel() {
        #expect(DictateLink.parse(url("hotsauce://dictate/pause")) == .pause)
        #expect(DictateLink.parse(url("HOTSAUCE://Dictate/Pause")) == .pause)
        var m = HotkeyStateMachine()
        #expect(m.link(.pause) == .none) // idle
        #expect(m.link(.start) == .start)
        #expect(m.link(.pause) == .pause)
        #expect(m.state == .paused)
        #expect(m.link(.pause) == .resume)
        #expect(m.state == .handsFree)
        #expect(m.link(.pause) == .pause)
        #expect(m.link(.stop) == .finish)
        #expect(m.state == .idle)
        #expect(m.link(.start) == .start)
        #expect(m.link(.pause) == .pause)
        #expect(m.link(.cancel) == .cancel)
        #expect(m.state == .idle)
    }
}
