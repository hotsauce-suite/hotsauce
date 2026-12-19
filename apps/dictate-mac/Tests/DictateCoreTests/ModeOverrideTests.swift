import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-mode-shortcut.md, R2: one-off mode switches auto-revert to default.
@Suite struct ModeOverrideTests {
    @Test func menuBarOverrideAppliesToOneDictationThenReverts() {
        var state = ModeOverride()
        #expect(state.effective(defaultMode: .clean) == .clean)
        #expect(!state.isOverriding(defaultMode: .clean))

        state.setOneOff(.voice, defaultMode: .clean)
        #expect(state.next == .voice)
        #expect(state.effective(defaultMode: .clean) == .voice)
        #expect(state.isOverriding(defaultMode: .clean))

        // First tap of a double-tap (< 300ms) or a cancelled chord does NOT lose the armed override.
        #expect(state.begin(defaultMode: .clean) == .voice)
        state.end(consumed: false)
        #expect(state.next == .voice)

        // Second tap starts hands-free and finishes -> reverts to default.
        #expect(state.begin(defaultMode: .clean) == .voice)
        state.end(consumed: true)
        #expect(state.next == nil)
        #expect(state.active == nil)
        #expect(state.effective(defaultMode: .clean) == .clean)
    }

    @Test func writeOutKeyForcesVoiceWithoutChangingDefault() {
        var state = ModeOverride()
        #expect(state.begin(defaultMode: .clean, forcedMode: .voice) == .voice)
        #expect(state.effective(defaultMode: .clean) == .voice)
        state.end(consumed: true)
        #expect(state.effective(defaultMode: .clean) == .clean)
    }

    @Test func cyclingBadgeUpdatesActiveRecordingOnlyAndRevertsAfter() {
        var state = ModeOverride()
        #expect(state.begin(defaultMode: .clean) == .clean)
        #expect(state.cycleActive(defaultMode: .clean) == .voice)
        #expect(state.effective(defaultMode: .clean) == .voice)
        #expect(state.cycleActive(defaultMode: .clean) == .literal)
        #expect(state.cycleActive(defaultMode: .clean) == .clean)
        #expect(state.cycleActive(defaultMode: .clean) == .voice)
        state.end(consumed: true)
        #expect(state.effective(defaultMode: .clean) == .clean)
    }

    @Test func pickingDefaultOrClearingDropsOneOffOverride() {
        var state = ModeOverride()
        state.setOneOff(.literal, defaultMode: .clean)
        state.setOneOff(.clean, defaultMode: .clean)
        #expect(state.next == nil)

        state.setOneOff(.voice, defaultMode: .clean)
        state.clearOneOff()
        #expect(state.next == nil)
    }
}
