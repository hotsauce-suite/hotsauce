import Foundation

// Instant AirPods mic (docs/PLAN-airpods-instant-mic.md).
//
// Opening a Bluetooth headset's mic makes macOS switch it from music mode (A2DP) into call mode
// (HFP), which takes a second or more on every start and, in plain call mode, makes music sound
// muffled. Newer AirPods (Pro 2 and later, AirPods 4, Max 2) on macOS 15+ support a 48 kHz
// "stereo call mode" that still sounds like music. Dictate switches them into it on the first
// dictation, keeps the link ready with a silent IOProc that has every stream turned off (no audio
// read, no orange dot), and switches back to music mode after a quiet spell.
//
// The approach and Apple's undocumented property codes come from Airband by Kaeden Murphy
// (MIT; where to find it is in Resources/ThirdPartyNotices.txt). This file is the testable decisions; the Core
// Audio calls live in HotsauceDictate/BluetoothHeadset.swift.

/// What a Bluetooth headset reports about itself, read from Apple's Bluetooth audio driver.
public struct HeadsetState: Equatable, Sendable {
    /// Which Bluetooth profile the headset is in now.
    public enum Profile: Equatable, Sendable {
        /// Music mode (A2DP, `'tacl'`): no mic.
        case music
        /// Call mode (SCO/HFP, `'tsco'`), at `sampleRate`: 48 kHz is stereo call mode.
        case call
        /// Anything else (LE Audio, unknown, unreadable).
        case other
    }

    /// `'shsp'`: the headset can do stereo call mode.
    public var stereoSupported: Bool
    /// `'shal'`: nil when not published; false while a Bluetooth keyboard, mouse or controller blocks it.
    public var stereoAllowed: Bool?
    /// `'btfo'` can be written.
    public var formatSettable: Bool
    public var profile: Profile
    public var sampleRate: Double
    /// Some app (this one's keeper included) has the headset's mic running.
    public var inputRunning: Bool
    /// Something is playing through the headset. Asking for stereo call mode then gets 24 kHz
    /// instead of 48 kHz.
    public var outputRunning: Bool

    public init(
        stereoSupported: Bool, stereoAllowed: Bool?, formatSettable: Bool, profile: Profile, sampleRate: Double,
        inputRunning: Bool, outputRunning: Bool = false
    ) {
        self.stereoSupported = stereoSupported
        self.stereoAllowed = stereoAllowed
        self.formatSettable = formatSettable
        self.profile = profile
        self.sampleRate = sampleRate
        self.inputRunning = inputRunning
        self.outputRunning = outputRunning
    }

    /// Stereo call mode can be used now.
    public var canUseStereo: Bool { stereoSupported && formatSettable && stereoAllowed != false }

    /// Already in 48 kHz stereo call mode.
    public var isStereoCall: Bool { profile == .call && sampleRate >= 44_100 }
}

public enum StereoCallMode {
    /// After the last dictation, how long the headset stays ready before going back to music mode.
    public static let holdFor: TimeInterval = 10 * 60
    /// How long to wait for the driver to report call mode after asking for it.
    public static let enterTimeout: TimeInterval = 1.5
    /// How long to wait for music mode after asking for it.
    public static let leaveTimeout: TimeInterval = 1.0

    /// What to do before opening a Bluetooth headset's mic.
    public enum Step: Equatable, Sendable {
        /// Ask for stereo call mode (write `btfo` = 1), wait for call mode, then hold the link.
        case enter
        /// Already in stereo call mode (ours, or left by another app): just hold the link.
        case hold
        /// Another app's call or recording holds plain call mode: open the mic as it is.
        case leaveAlone
        /// Plain call mode with nobody using it (left over from a disconnect): go back to music
        /// mode first, then enter.
        case resetThenEnter
        /// This headset can't do stereo call mode (older model, or a Bluetooth keyboard or mouse
        /// is blocking it): open the mic as it is.
        case unsupported
    }

    /// `ours`: this app put the headset in call mode and is holding it ready.
    public static func step(for state: HeadsetState, ours: Bool = false) -> Step {
        guard state.canUseStereo else { return .unsupported }
        switch state.profile {
        case .music:
            return .enter
        case .call:
            if state.isStereoCall { return .hold }
            // Ours at 24 kHz (music was playing when it switched): go up to 48 kHz once nothing
            // plays, otherwise keep it as it is, still ready.
            if ours { return state.outputRunning ? .hold : .resetThenEnter }
            return state.inputRunning ? .leaveAlone : .resetThenEnter
        case .other:
            return .unsupported
        }
    }

    /// Whether a headset held ready since `lastUse` should go back to music mode at `now`.
    public static func shouldRelease(lastUse: TimeInterval, now: TimeInterval, recording: Bool) -> Bool {
        !recording && now - lastUse >= holdFor
    }

    /// Left and right volumes to put back after a mode switch, from what they were before it.
    /// Correct a louder or unbalanced driver level at the switch. A quieter level or a newly
    /// silenced channel may be intentional and must never get turned back up.
    public static func volumesToRestore(saved: [Float], now: [Float]) -> [Float]? {
        guard saved.count == now.count, let oldPeak = saved.max(), let peak = now.max(),
              peak >= oldPeak, !zip(saved, now).contains(where: { $0 > 0 && $1 == 0 })
        else { return nil }
        let changed = zip(saved, now).contains { abs($0 - $1) > 0.01 }
        return changed ? saved.map { min(max($0, 0), 1) } : nil
    }
}
