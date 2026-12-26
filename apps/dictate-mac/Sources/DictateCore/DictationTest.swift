import Foundation

/// What Settings → This Mac → Test dictation key shows, step by step (docs/PLAN-fast-shortcut.md,
/// R7). The app tells the page each step as it happens with a `hotsauce:dictation-test` event on
/// the window; the page lights the steps up. Numbers and the mic's name only, never the words.
public enum DictationTestEvent: Equatable, Sendable {
    /// The dictation key went down and a recording is starting.
    case pressed
    /// The microphone is opening / switching modes, before usable sound has arrived.
    case connecting(mic: String)
    /// The key came up.
    case released
    /// The mic's first usable sound arrived, this long after the key went down.
    case listening(mic: String, ms: Int)
    /// The words were put in, this long after the key came up.
    case text(ms: Int)
    /// It stopped, and why, in words for people.
    case failed(String)

    public static let eventName = "hotsauce:dictation-test"

    var detail: [String: Any] {
        switch self {
        case .pressed: ["stage": "pressed"]
        case let .connecting(mic): ["stage": "connecting", "mic": mic]
        case .released: ["stage": "released"]
        case let .listening(mic, ms): ["stage": "listening", "mic": mic, "ms": ms]
        case let .text(ms): ["stage": "text", "ms": ms]
        case let .failed(message): ["stage": "failed", "message": message]
        }
    }

    /// The script that tells the page, with every value JSON-escaped.
    public var script: String {
        let data = (try? JSONSerialization.data(withJSONObject: detail, options: [.sortedKeys])) ?? Data("{}".utf8)
        let json = String(decoding: data, as: UTF8.self)
        return "window.dispatchEvent(new CustomEvent('\(Self.eventName)', { detail: \(json) }))"
    }
}

/// The one-time tip when a dictation's mic is slow to start (R5): Bluetooth headsets often take
/// seconds to switch into call mode.
public enum SlowMic {
    /// First sound later than this after the key went down is slow.
    public static let thresholdMs = 1_000
    public static let tip = "Your mic is slow to start. Pick another under Settings → Dictate → Microphone priority."

    public static func isSlow(ms: Int) -> Bool { ms > thresholdMs }
}
