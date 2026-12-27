import Foundation

/// When the Mac's direct-to-Deepgram path may start an early cleanup in a pause, with the same
/// rules as the server's own stream (`MAX_SPECULATIONS` in apps/server/src/dictation/socket.ts):
/// at most four per dictation, one at a time, never twice on the same words, and in clean mode
/// only. Each one is a model call the server finishes even if the Mac stops waiting, and a slot
/// of the member's 30 a minute, so a long dictation mustn't send one per pause.
public struct SpeculationPolicy: Sendable, Equatable {
    public static let maxPerDictation = 4

    public private(set) var fired = 0
    public private(set) var inFlight = false
    /// A pause came while one was in flight: try again with the newest words once it settles.
    public private(set) var pending = false
    public private(set) var lastText: String?

    public init() {}

    /// Whether to start an early cleanup of `text` now. While one is in flight it never cancels
    /// it: it remembers to try once more when that one settles.
    public mutating func shouldFire(_ text: String, mode: DictationMode) -> Bool {
        guard mode == .clean, fired < Self.maxPerDictation else { return false }
        if inFlight {
            pending = true
            return false
        }
        guard text != lastText else { return false }
        fired += 1
        inFlight = true
        lastText = text
        return true
    }

    /// The early cleanup came back, failed or was cancelled. True when a pause came meanwhile, so
    /// the caller asks again with the newest words.
    public mutating func settled() -> Bool {
        inFlight = false
        defer { pending = false }
        return pending
    }
}
