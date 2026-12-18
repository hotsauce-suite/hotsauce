import Foundation

/// Tracks a one-off dictation mode override (menu bar pick, floating pill badge click, or the
/// dedicated Write it out key) that applies to one dictation and reverts automatically to the
/// permanent Settings default afterward (docs/PLAN-dictate-mode-shortcut.md, R2).
public struct ModeOverride: Equatable, Sendable {
    /// Armed for the next dictation only (e.g. chosen from the menu bar). Nil means use default.
    public private(set) var next: DictationMode?
    /// Locked in for the dictation currently recording. Nil when idle.
    public private(set) var active: DictationMode?

    public init(next: DictationMode? = nil, active: DictationMode? = nil) {
        self.next = next
        self.active = active
    }

    /// The mode that applies right now (active dictation, else armed next override, else default).
    public func effective(defaultMode: DictationMode) -> DictationMode {
        active ?? next ?? defaultMode
    }

    /// Whether the current or next dictation is overriding the permanent default.
    public func isOverriding(defaultMode: DictationMode) -> Bool {
        effective(defaultMode: defaultMode) != defaultMode
    }

    /// Menu bar pick: sets a one-off mode for the active dictation (if recording) or the next one.
    public mutating func setOneOff(_ mode: DictationMode, defaultMode: DictationMode) {
        if active != nil {
            active = mode
            next = nil
        } else {
            next = (mode == defaultMode) ? nil : mode
        }
    }

    /// Permanent default changed in Settings → This Mac: drops any pending one-off override.
    public mutating func clearOneOff() {
        next = nil
    }

    /// Cycles the active recording's mode (Clean up → Write it out → Literal → Clean up) when
    /// clicking the mode badge on the floating pill.
    @discardableResult
    public mutating func cycleActive(defaultMode: DictationMode) -> DictationMode {
        let current = effective(defaultMode: defaultMode)
        let cycled: DictationMode = switch current {
        case .clean: .voice
        case .voice: .literal
        case .literal: .clean
        }
        if active != nil {
            active = cycled
            next = nil
        } else {
            next = (cycled == defaultMode) ? nil : cycled
        }
        return cycled
    }

    /// Starts a dictation. `forcedMode` (e.g. `.voice` from the Write it out key) wins for this
    /// dictation without discarding an armed `next` override until the dictation actually completes
    /// (so a short double-tap first press or cancelled modifier chord doesn't lose `next`).
    @discardableResult
    public mutating func begin(defaultMode: DictationMode, forcedMode: DictationMode? = nil) -> DictationMode {
        let chosen = forcedMode ?? next ?? defaultMode
        active = chosen
        return chosen
    }

    /// Ends the active dictation. Pass `consumed: true` on finish or explicit cancel (Esc) to
    /// revert back to the permanent default; pass `consumed: false` on short taps (double-tap
    /// first press) or cancelled modifier chords (`⌥E`) so an armed menu-bar pick survives.
    public mutating func end(consumed: Bool) {
        active = nil
        if consumed { next = nil }
    }
}
