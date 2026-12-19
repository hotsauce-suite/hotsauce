import Foundation
import Testing
@testable import DictateCore

@Suite struct HotkeyStateMachineTests {
    #if canImport(Darwin)
    @Test func shortcutIsExclusiveUntilReleased() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        var first = ShortcutLease(name: "rightOption", directory: directory)
        try #require(first != nil)
        withExtendedLifetime(first) {
            #expect(ShortcutLease(name: "rightOption", directory: directory) == nil)
            #expect(ShortcutLease(name: "rightControl", directory: directory) != nil)
        }
        first = nil
        #expect(ShortcutLease(name: "rightOption", directory: directory) != nil)
    }
    #endif

    @Test func doubleTapRequiresTheSameShortcut() {
        let primary = HotkeyStateMachine.Source.primary(.rightOption)
        let alternate = HotkeyStateMachine.Source.writeOut(.rightControl)
        for (first, second) in [(primary, alternate), (alternate, primary), (primary, .mouse(3)), (primary, .primary(.fn))] {
            var machine = HotkeyStateMachine()
            #expect(machine.keyDown(at: 0, source: first) == .start)
            #expect(machine.keyUp(at: 0.08) == .cancel)
            #expect(machine.keyDown(at: 0.27, source: second) == .start)
            #expect(machine.keyUp(at: 1) == .finish)
            #expect(!machine.isRecording)
        }
    }

    @Test func aRestartMustHearAudioBeforeSendIsArmed() {
        var m = HotkeyStateMachine()
        m.startHandsFree()
        #expect(m.canSend(announced: true, resuming: false))
        #expect(m.togglePause() == .pause)
        #expect(!m.canSend(announced: true, resuming: false))
        #expect(m.togglePause() == .resume)
        #expect(!m.canSend(announced: false, resuming: false))
        #expect(!m.canSend(announced: true, resuming: true))
        m.restorePaused()
        #expect(!m.canSend(announced: true, resuming: false))
        #expect(m.togglePause() == .resume)
        #expect(m.canSend(announced: true, resuming: false))
    }

    @Test func shiftShortcutAndPausesNeverSend() {
        #expect(!shiftSends(shiftHeld: true, hotkey: .rightOption, endingKey: .rightShift))
        #expect(!shiftSends(shiftHeld: true, hotkey: .rightShift, endingKey: .rightOption))
        #expect(!shiftSends(shiftHeld: true, hotkey: .rightOption, paused: true))
        #expect(shiftSends(shiftHeld: true, hotkey: .rightOption))
    }

    @Test func holdToTalk() {
        var m = HotkeyStateMachine()
        #expect(m.keyDown(at: 0) == .start)
        #expect(m.isRecording)
        #expect(m.keyDown(at: 0.2) == .none) // key repeat
        #expect(m.keyUp(at: 1.5) == .finish)
        #expect(m.state == .idle)
    }

    @Test func aShortTapIsIgnored() {
        var m = HotkeyStateMachine()
        #expect(m.keyDown(at: 0) == .start)
        #expect(m.keyUp(at: 0.2) == .cancel)
        #expect(!m.isRecording)
        // Long after: a fresh hold, not hands-free.
        #expect(m.keyDown(at: 5) == .start)
        #expect(m.state == .holding(since: 5))
    }

    @Test func doubleTapIsHandsFreeUntilTappedAgain() {
        var m = HotkeyStateMachine()
        #expect(m.keyDown(at: 0) == .start)
        #expect(m.keyUp(at: 0.1) == .cancel)
        #expect(m.keyDown(at: 0.3) == .start)
        #expect(m.state == .handsFree)
        #expect(m.keyUp(at: 0.4) == .none)
        #expect(m.isRecording)
        #expect(m.keyDown(at: 9) == .finish)
        #expect(m.state == .idle)
        #expect(m.keyUp(at: 9.1) == .none)
    }

    @Test func escapeCancelsHoldingAndHandsFree() {
        var m = HotkeyStateMachine()
        _ = m.keyDown(at: 0)
        #expect(m.escape() == .cancel)
        #expect(m.keyUp(at: 2) == .none)
        _ = m.keyDown(at: 3)
        _ = m.keyUp(at: 3.1)
        _ = m.keyDown(at: 3.2)
        #expect(m.escape() == .cancel)
        #expect(m.state == .idle)
        #expect(m.escape() == .none) // not recording: Esc goes to the app
    }

    @Test func aShortcutWhileHoldingIsNotADictation() {
        var m = HotkeyStateMachine()
        _ = m.keyDown(at: 0)
        #expect(m.otherKeyDown() == .cancel)
        #expect(m.keyUp(at: 2) == .none)
        _ = m.keyDown(at: 3)
        _ = m.keyUp(at: 3.1)
        #expect(m.otherKeyDown() == .none)
        #expect(m.keyDown(at: 3.2) == .start)
        #expect(m.state == .holding(since: 3.2)) // the typing broke the double-tap
    }

    @Test func typingDuringHandsFreeKeepsRecording() {
        var m = HotkeyStateMachine()
        _ = m.keyDown(at: 0); _ = m.keyUp(at: 0.1); _ = m.keyDown(at: 0.2)
        #expect(m.otherKeyDown() == .none)
        #expect(m.state == .handsFree)
    }

    @Test func modifierEventsAreReadFromTheDeviceBits() {
        // Right option down while left option is also held, then up while left stays down.
        let leftAndRight: UInt64 = 0x80000 | 0x20 | 0x40
        let leftOnly: UInt64 = 0x80000 | 0x20
        #expect(Hotkey.rightOption.isDown(keyCode: 61, flags: leftAndRight) == true)
        #expect(Hotkey.rightOption.isDown(keyCode: 61, flags: leftOnly) == false)
        #expect(Hotkey.rightOption.isDown(keyCode: 58, flags: leftAndRight) == nil) // left option key
        #expect(Hotkey.rightCommand.isDown(keyCode: 54, flags: 0x100000 | 0x10) == true)
        #expect(Hotkey.fn.isDown(keyCode: 63, flags: 0x800000) == true)
        #expect(Hotkey.fn.isDown(keyCode: 63, flags: 0) == false)
        // Right Control and Right Shift: only the right-hand key, whatever the left one does.
        #expect(Hotkey.rightControl.isDown(keyCode: 62, flags: 0x40000 | 0x2000) == true)
        #expect(Hotkey.rightControl.isDown(keyCode: 62, flags: 0x40000 | 0x1) == false)
        #expect(Hotkey.rightControl.isDown(keyCode: 59, flags: 0x40000 | 0x1) == nil) // left control
        #expect(Hotkey.rightShift.isDown(keyCode: 60, flags: 0x20000 | 0x4) == true)
        #expect(Hotkey.rightShift.isDown(keyCode: 60, flags: 0x20000 | 0x2) == false)
        #expect(Hotkey.rightShift.isDown(keyCode: 56, flags: 0x20000 | 0x2) == nil) // left shift
    }

    @Test func everyKeyIsDistinctAndSaved() {
        #expect(Set(Hotkey.allCases.map(\.keyCode)).count == Hotkey.allCases.count)
        for key in Hotkey.allCases { #expect(Hotkey(rawValue: key.rawValue) == key) }
        #expect(Hotkey.allCases.count == 5)
    }

    @Test func pauseAndResumeOnlyWorkInHandsFree() {
        var m = HotkeyStateMachine()
        // Idle and hold-to-talk ignore pause.
        #expect(m.togglePause() == .none)
        _ = m.keyDown(at: 0)
        #expect(!m.isHandsFree)
        #expect(m.togglePause() == .none)
        _ = m.keyUp(at: 0.1) // short tap -> awaitingSecondTap
        #expect(m.togglePause() == .none)
        _ = m.keyDown(at: 0.25) // hands-free
        #expect(m.state == .handsFree)
        #expect(m.isHandsFree)

        #expect(m.togglePause() == .pause)
        #expect(m.state == .paused)
        #expect(m.isPaused)
        #expect(m.isHandsFree)
        #expect(m.isRecording)
        #expect(m.otherKeyDown() == .none) // typing while paused does nothing

        #expect(m.togglePause() == .resume)
        #expect(m.state == .handsFree)
        #expect(!m.isPaused)

        // restorePaused puts it back if mic reopen fails.
        m.restorePaused()
        #expect(m.state == .paused)

        // Existing keys finish, send, or cancel while paused.
        #expect(m.keyDown(at: 5) == .finish)
        #expect(m.state == .idle)

        m.startHandsFree()
        #expect(m.togglePause() == .pause)
        #expect(m.send() == .send)
        #expect(m.state == .idle)

        m.startHandsFree()
        #expect(m.togglePause() == .pause)
        #expect(m.escape() == .cancel)
        #expect(m.state == .idle)
    }
}
