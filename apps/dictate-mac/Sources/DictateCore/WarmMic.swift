import Foundation

/// Microphone readiness and legacy Bluetooth warm-mic compatibility.
///
/// The three-minute idle Bluetooth microphone hold (`keepMicReady`) is retired on updated builds
/// so the microphone is never kept open between dictations. `key`, `isOn`, `set` and `staysWarm`
/// remain in `DictateCore` for compatibility with saved preferences and older bridge payloads.
public enum WarmMic {
    /// Retired: kept only as a historical constant.
    public static let seconds: TimeInterval = 180
    /// Retired: kept only as a historical constant.
    public static let preRollSeconds: TimeInterval = 0.5
    /// How long after key-down a dictation may wait before showing "Connecting microphone…".
    public static let connectingAfter: TimeInterval = 0.35
    /// A block quieter than this is the digital silence a headset sends while it switches modes.
    public static let realSoundLevel: Float = 0.0001

    /// Legacy UserDefaults key for "Keep the mic ready for Bluetooth headsets".
    public static let key = "keepMicReady"

    /// Always false on updated builds: the microphone is released immediately when dictation ends.
    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool {
        false
    }

    /// Clears any legacy saved preference so downgrading or inspecting defaults sees it off.
    public static func set(_ on: Bool, in defaults: UserDefaults = .standard) {
        defaults.set(false, forKey: key)
    }

    /// Never keeps a microphone open between dictations.
    public static func staysWarm(settingOn: Bool, bluetooth: Bool) -> Bool {
        false
    }
}

/// Ring buffer kept in `DictateCore` for source compatibility with older tests.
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

/// Truthful microphone readiness: distinguishes a dead stream (no PCM callbacks), digital silence
/// (all-zero buffers while Bluetooth switches profiles or a hardware mute switch is on), and
/// usable audio (`level > WarmMic.realSoundLevel`). Never pretends readiness solely because a timer
/// elapsed.
public struct FirstSound: Equatable, Sendable {
    public enum SilenceKind: Equatable, Sendable {
        /// No audio callbacks have arrived from the device at all.
        case deadStream
        /// Callbacks arrived, but every buffer was digital silence.
        case digitalSilence
    }

    public private(set) var receivedBuffer = false
    public private(set) var heard = false

    public init(heard: Bool = false) {
        self.receivedBuffer = heard
        self.heard = heard
    }

    public mutating func push(level: Float) {
        receivedBuffer = true
        if level > WarmMic.realSoundLevel { heard = true }
    }

    /// True when the press has lasted long enough to be a dictation and usable sound has arrived.
    public func ready(heldFor: TimeInterval, minimumHold: TimeInterval) -> Bool {
        guard heldFor >= minimumHold else { return false }
        return heard
    }

    /// True when the user has held the key past `WarmMic.connectingAfter` and usable sound has not
    /// arrived yet (e.g. Bluetooth HFP still negotiating).
    public func isConnecting(heldFor: TimeInterval) -> Bool {
        !heard && heldFor >= WarmMic.connectingAfter
    }

    /// Explains why usable audio has not arrived yet, or nil once usable audio has been heard.
    public var silenceKind: SilenceKind? {
        guard !heard else { return nil }
        return receivedBuffer ? .digitalSilence : .deadStream
    }
}
