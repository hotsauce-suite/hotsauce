import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-polish.md, R8 to R10.

@Suite struct WarmMicTests {
    @Test func staysWarmOnlyForBluetoothWithTheSettingOn() {
        #expect(WarmMic.staysWarm(settingOn: true, bluetooth: true))
        #expect(!WarmMic.staysWarm(settingOn: false, bluetooth: true))
        #expect(!WarmMic.staysWarm(settingOn: true, bluetooth: false))
    }

    @Test func theSettingDefaultsOffAndRespectsSavedChoices() {
        let defaults = UserDefaults(suiteName: "warm-mic-\(UUID())")!
        #expect(!WarmMic.isOn(defaults))
        WarmMic.set(true, in: defaults)
        #expect(WarmMic.isOn(defaults))
        WarmMic.set(false, in: defaults)
        #expect(!WarmMic.isOn(defaults))
    }

    @Test func thisMacPageReadsAndSetsIt() {
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": false]) == .set(.keepMicReady(false)))
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": "no"]) == nil)
        #expect(MacSettingsBridge.parse(["type": "set", "key": "keepMicReady", "value": 0]) == nil)
        var snapshot = MacSettingsBridge.Snapshot(
            hotkey: .fn, mode: .clean, edgeGlow: true, meetingReminders: false, offerCallNotes: true, callNotesSupported: false,
            openAtLogin: false, showInMenuBar: true, menuBarIconHidden: false, historyDays: 30,
            microphoneChoice: nil, microphones: [],
            microphone: true, accessibility: true, location: true, notifications: .on, connected: true, account: nil
        )
        #expect(snapshot.reply["keepMicReady"] as? Bool == false)
        snapshot.keepMicReady = true
        #expect(snapshot.reply["keepMicReady"] as? Bool == true)
    }

    @Test func preRollKeepsTheLastHalfSecond() {
        var roll = PreRoll()
        #expect(roll.capacity == 8_000)
        roll.append([Int16](repeating: 1, count: 5_000))
        roll.append([Int16](repeating: 2, count: 5_000))
        let out = roll.drain()
        #expect(out.count == 8_000)
        #expect(out.prefix(3_000).allSatisfy { $0 == 1 })
        #expect(out.suffix(5_000).allSatisfy { $0 == 2 })
        #expect(roll.drain().isEmpty)
    }

    @Test func preRollKeepsOrderAcrossWraps() {
        var roll = PreRoll(capacity: 4)
        roll.append([1, 2, 3])
        roll.append([4, 5])
        #expect(roll.drain() == [2, 3, 4, 5])
        roll.append([9, 10, 11, 12, 13, 14])
        #expect(roll.drain() == [11, 12, 13, 14])
        roll.append([7])
        #expect(roll.drain() == [7])
    }

    @Test func theStartSoundWaitsForRealSound() {
        var first = FirstSound()
        #expect(!first.ready(heldFor: 0.3, minimumHold: 0.25)) // the headset sends silence while it switches
        first.push(level: 0)
        #expect(!first.ready(heldFor: 0.8, minimumHold: 0.25))
        first.push(level: 0.01)
        #expect(!first.ready(heldFor: 0.1, minimumHold: 0.25)) // still a tap
        #expect(first.ready(heldFor: 0.3, minimumHold: 0.25))
    }

    @Test func theStartSoundDoesNotWaitForever() {
        let first = FirstSound()
        #expect(!first.ready(heldFor: 1.4, minimumHold: 0.25))
        #expect(first.ready(heldFor: 1.5, minimumHold: 0.25))
    }

    @Test func aWarmMicHasAlreadyHeardSound() {
        let first = FirstSound(heard: true)
        #expect(first.ready(heldFor: 0.25, minimumHold: 0.25))
    }
}
