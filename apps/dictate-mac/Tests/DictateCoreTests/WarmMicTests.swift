import Foundation
import Testing
@testable import DictateCore

@Suite struct WarmMicTests {
    @Test func neverKeepsTheMicOpenBetweenDictations() {
        #expect(!WarmMic.staysWarm(settingOn: true, bluetooth: true))
        #expect(!WarmMic.staysWarm(settingOn: false, bluetooth: true))
        #expect(!WarmMic.staysWarm(settingOn: true, bluetooth: false))
    }

    @Test func retiredSettingAlwaysReportsOffAndClearsSavedTrue() {
        let defaults = UserDefaults(suiteName: "warm-mic-\(UUID())")!
        defaults.set(true, forKey: WarmMic.key)
        #expect(!WarmMic.isOn(defaults))
        WarmMic.set(true, in: defaults)
        #expect(!WarmMic.isOn(defaults))
        #expect(defaults.bool(forKey: WarmMic.key) == false)
    }

    @Test func bridgeStillParsesLegacyKeepMicReadyForCompatibilityAndOmitsItFromNewSnapshots() {
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": false]) == .set(.keepMicReady(false)))
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": "no"]) == nil)
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": 0]) == nil)
        let snapshot = MacSettingsBridge.Snapshot(
            hotkey: .fn, mode: .clean, edgeGlow: true, meetingReminders: false, offerCallNotes: true, callNotesSupported: false,
            openAtLogin: false, showInMenuBar: true, menuBarIconHidden: false, historyDays: 30,
            microphoneChoice: nil, microphones: [],
            microphone: true, accessibility: true, location: true, notifications: .on, connected: true, account: nil
        )
        #expect(snapshot.reply["keepMicReady"] == nil)
    }

    @Test func truthfulReadinessWaitsForUsableSignalAndDistinguishesSilenceKinds() {
        var first = FirstSound()
        #expect(first.silenceKind == .deadStream)
        #expect(!first.ready(heldFor: 0.3, minimumHold: 0.25))
        #expect(!first.ready(heldFor: 2.0, minimumHold: 0.25)) // never fakes ready from a timer alone
        #expect(first.isConnecting(heldFor: WarmMic.connectingAfter))

        // Digital silence while Bluetooth switches profile: received buffer, still not usable.
        first.push(level: 0)
        #expect(first.receivedBuffer)
        #expect(first.silenceKind == .digitalSilence)
        #expect(!first.ready(heldFor: 1.5, minimumHold: 0.25))

        // Real signal arrives: ready once hold passes minimumHold.
        first.push(level: 0.01)
        #expect(first.silenceKind == nil)
        #expect(!first.isConnecting(heldFor: 1.5))
        #expect(!first.ready(heldFor: 0.1, minimumHold: 0.25)) // still a tap
        #expect(first.ready(heldFor: 0.3, minimumHold: 0.25))
    }
}
