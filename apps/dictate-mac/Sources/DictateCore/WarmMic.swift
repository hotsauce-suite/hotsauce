import Foundation

/// Keeping a Bluetooth mic ready between dictations, so the first words aren't lost while AirPods
/// switch into headset mode (docs/PLAN-dictate-polish.md, R8 to R10).
public enum WarmMic {
    /// How long the mic stays open after a dictation ends.
    public static let seconds: TimeInterval = 180
    /// How much of the sound from just before the key press a dictation starts with.
    public static let preRollSeconds: TimeInterval = 0.5
    /// The longest the start sound waits for the first real sound from the mic.
    public static let firstSoundWait: TimeInterval = 1.5
    /// A block quieter than this is the digital silence a headset sends while it switches modes.
    public static let realSoundLevel: Float = 0.0001

    /// UserDefaults key for Settings → This Mac → "Keep the mic ready for Bluetooth headsets".
    public static let key = "keepMicReady"

    /// Opt in to avoid keeping headphones in call mode by default.
    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: key) as? Bool ?? false
    }

    public static func set(_ on: Bool, in defaults: UserDefaults = .standard) {
        defaults.set(on, forKey: key)
    }

    /// Whether to keep the mic open once a dictation ends: only for a Bluetooth input, and only
    /// with the setting on. (A meeting recording opens its own engine; macOS shares the mic.)
    public static func staysWarm(settingOn: Bool, bluetooth: Bool) -> Bool {
        settingOn && bluetooth
    }
}

/// The last few samples heard while the mic is kept ready, oldest first. Never sent anywhere: a
/// dictation that starts takes them as its first half second; otherwise they are overwritten.
public struct PreRoll: Sendable {
    public let capacity: Int
    private var buffer: [Int16]
    private var start = 0
    public private(set) var count = 0

    public init(capacity: Int = Int(WarmMic.preRollSeconds * 16_000)) {
        self.capacity = max(0, capacity)
        buffer = [Int16](repeating: 0, count: self.capacity)
    }

    public mutating func append(_ samples: [Int16]) {
        guard capacity > 0 else { return }
        for sample in samples.suffix(capacity) {
            let end = (start + count) % capacity
            buffer[end] = sample
            if count < capacity {
                count += 1
            } else {
                start = (start + 1) % capacity
            }
        }
    }

    /// Everything held, oldest first, and empties it.
    public mutating func drain() -> [Int16] {
        var out: [Int16] = []
        out.reserveCapacity(count)
        for i in 0..<count { out.append(buffer[(start + i) % capacity]) }
        start = 0
        count = 0
        return out
    }
}

/// Whether the start sound can play yet (R9): the press has lasted long enough to be a dictation,
/// and the mic has sent real sound, or it has waited `WarmMic.firstSoundWait` for it.
public struct FirstSound: Equatable, Sendable {
    public private(set) var heard = false

    public init(heard: Bool = false) {
        self.heard = heard
    }

    public mutating func push(level: Float) {
        if level > WarmMic.realSoundLevel { heard = true }
    }

    public func ready(heldFor: TimeInterval, minimumHold: TimeInterval) -> Bool {
        guard heldFor >= minimumHold else { return false }
        return heard || heldFor >= WarmMic.firstSoundWait
    }
}
