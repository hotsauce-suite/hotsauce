import Testing
@testable import DictateCore

@Suite struct StereoCallModeTests {
    func airPods(
        supported: Bool = true,
        allowed: Bool? = true,
        settable: Bool = true,
        profile: HeadsetState.Profile = .music,
        rate: Double = 48_000,
        inputRunning: Bool = false
    ) -> HeadsetState {
        HeadsetState(stereoSupported: supported, stereoAllowed: allowed, formatSettable: settable, profile: profile, sampleRate: rate, inputRunning: inputRunning)
    }

    @Test func entersStereoCallModeFromMusic() {
        #expect(StereoCallMode.step(for: airPods()) == .enter)
    }

    @Test func holdsWhenAlreadyInStereoCallMode() {
        #expect(StereoCallMode.step(for: airPods(profile: .call, rate: 48_000, inputRunning: true)) == .hold)
        #expect(StereoCallMode.step(for: airPods(profile: .call, rate: 48_000)) == .hold)
    }

    @Test func leavesAnotherAppsCallAlone() {
        #expect(StereoCallMode.step(for: airPods(profile: .call, rate: 16_000, inputRunning: true)) == .leaveAlone)
        #expect(StereoCallMode.step(for: airPods(profile: .call, rate: 24_000, inputRunning: true)) == .leaveAlone)
    }

    @Test func resetsAnIdleLeftoverCallMode() {
        #expect(StereoCallMode.step(for: airPods(profile: .call, rate: 16_000)) == .resetThenEnter)
    }

    @Test func olderHeadsetsAndBlockedOnesAreUnsupported() {
        #expect(StereoCallMode.step(for: airPods(supported: false)) == .unsupported)
        #expect(StereoCallMode.step(for: airPods(settable: false)) == .unsupported)
        // A Bluetooth keyboard or mouse blocks stereo call mode.
        #expect(StereoCallMode.step(for: airPods(allowed: false)) == .unsupported)
        #expect(StereoCallMode.step(for: airPods(profile: .other)) == .unsupported)
    }

    @Test func olderDriverWithoutTheAllowedFlagStillWorks() {
        #expect(StereoCallMode.step(for: airPods(allowed: nil)) == .enter)
    }

    @Test func goesBackToMusicModeAfterTenQuietMinutes() {
        #expect(!StereoCallMode.shouldRelease(lastUse: 0, now: 599, recording: false))
        #expect(StereoCallMode.shouldRelease(lastUse: 0, now: 600, recording: false))
        #expect(!StereoCallMode.shouldRelease(lastUse: 0, now: 3_600, recording: true))
    }

    @Test func putsMusicVolumeAndBalanceBack() {
        // The driver came back louder on one side.
        #expect(StereoCallMode.volumesToRestore(saved: [0.5, 0.5], now: [0.8, 0.4]) == [0.5, 0.5])
        #expect(StereoCallMode.volumesToRestore(saved: [0.5, 0.5], now: [0.505, 0.5]) == nil)
        #expect(StereoCallMode.volumesToRestore(saved: [], now: [0.3]) == nil)
        #expect(StereoCallMode.volumesToRestore(saved: [0.5], now: [0.3, 0.3]) == nil)
    }

    @Test func respectsMuteLowerAndManualVolumeChangesDuringASwitch() {
        let before: [Float] = [0.5, 0.5]
        for level: Float in [0, 0.1, 0.375] {
            #expect(StereoCallMode.volumesToRestore(saved: before, now: [level, level]) == nil)
        }
        #expect(StereoCallMode.volumesToRestore(saved: before, now: [0.5, 0]) == nil)
        #expect(StereoCallMode.volumesToRestore(saved: [0.5], now: [0]) == nil)
    }

    @Test func upgradesOurOwnLowStereoOnceNothingPlays() {
        var low = airPods(profile: .call, rate: 24_000, inputRunning: true)
        #expect(StereoCallMode.step(for: low, ours: true) == .resetThenEnter)
        low.outputRunning = true
        #expect(StereoCallMode.step(for: low, ours: true) == .hold)
        #expect(StereoCallMode.step(for: low, ours: false) == .leaveAlone)
    }
}
