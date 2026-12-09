import Foundation

/// A dictation that heard nothing (docs/PLAN-dictate-polish.md, R11 to R13).
public struct QuietRecording: Equatable, Sendable {
    /// The loudest block of a recording with someone speaking is well above this, even softly and
    /// from across a desk; a room with nobody talking stays below it. (`SilenceWatch.silentLevel`
    /// is lower still: a mic that hears nothing at all.)
    public static let speechLevel: Float = 0.005

    public private(set) var loudest: Float = 0

    public init() {}

    public mutating func push(level: Float) {
        loudest = max(loudest, level)
    }

    /// Nothing worth sending: the speech service would only guess ("Thank you.") (R11).
    public var heardNothing: Bool { loudest < Self.speechLevel }

    /// A MacBook's built-in mic can't hear with the lid closed (R13). `builtIn`: the mic dictation
    /// uses now is the Mac's own.
    public static func lidWarning(lidClosed: Bool, builtIn: Bool) -> Bool {
        lidClosed && builtIn
    }

    public static let lidMessage = "Lid closed: the built-in mic can’t hear you"
    public static let nothingMessage = "Didn’t hear anything"
}

extension DictationRecord {
    /// A dictation with no words, kept before silent ones stopped being sent: left out of the
    /// history and the numbers (R12).
    public var isSilent: Bool { words == 0 }
}

extension Array where Element == DictationRecord {
    /// The history as people see it: without silent dictations (R12).
    public var heard: [DictationRecord] { filter { !$0.isSilent } }
}
