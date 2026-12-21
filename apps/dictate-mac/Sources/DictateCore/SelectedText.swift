import Foundation

/// Pure logic for "Selected text + dictate" (docs/PLAN-dictate-selected-text.md):
/// normalizing Accessibility-captured selections, deciding when selection context is active,
/// encoding the backwards-compatible request header, and choosing paste-in-place vs clipboard copy.
public enum SelectedText {
    /// Matches the server's `MAX_SELECTED_TEXT` and WriteOut's `MAX_CONTEXT`.
    public static let maxLength = 4_000
    /// Sent as a UTF-8 Base64 header so older servers ignore it safely instead of rejecting strict JSON.
    public static let headerName = "X-Hotsauce-Selected-Text"

    public enum Delivery: Equatable, Sendable {
        case pasteInPlace
        case copyOnly(message: String)
    }

    /// Trims surrounding whitespace, returns nil if empty, and caps at `maxLength` UTF-16 code units
    /// (matching the server's JS/Zod string length cap) without splitting grapheme clusters.
    public static func normalize(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.utf16.count <= maxLength { return trimmed }
        var out = ""
        out.reserveCapacity(maxLength)
        var units = 0
        for ch in trimmed {
            let next = units + ch.utf16.count
            if next > maxLength { break }
            out.append(ch)
            units = next
        }
        return out.isEmpty ? nil : out
    }

    /// Never send a truncated selection. Check the original range, including whitespace
    /// that normalization would otherwise hide.
    public static func editableContext(_ raw: String?) -> String? {
        guard let raw, raw.utf16.count <= maxLength else { return nil }
        return normalize(raw)
    }

    /// A shared PID is not evidence that the user is still editing the same field.
    public static func unchanged(
        sameField: Bool, original: String?, range: NSRange?,
        current: String?, currentRange: NSRange?
    ) -> Bool {
        guard sameField, let range, range == currentRange, range.location != NSNotFound else { return false }
        // No text at key-down is still a specific caret. A missing range is not an empty one.
        if range.length == 0 { return original == nil && current == nil }
        guard let original, let current, range.length == original.utf16.count else { return false }
        return original.utf16.elementsEqual(current.utf16)
    }

    /// The service receives a trimmed selection; replacement keeps both original margins.
    public static func replacement(_ text: String, in original: String) -> String {
        let leading = original.prefix(while: { $0.isWhitespace })
        let trailing = original.reversed().prefix(while: { $0.isWhitespace }).reversed()
        return String(leading) + text.trimmingCharacters(in: .whitespacesAndNewlines) + String(trailing)
    }

    /// Base64-encoded UTF-8 value for `X-Hotsauce-Selected-Text`, or nil when empty.
    public static func headerValue(_ raw: String?) -> String? {
        guard let normalized = editableContext(raw) else { return nil }
        return Data(normalized.utf8).base64EncodedString()
    }

    /// Consent for a fresh request. Treat unknown settings as unavailable.
    public static func permitted(by choices: DictationClient.Choices?) -> Bool {
        guard let choices, choices.cleanupAvailable == true else { return false }
        return choices.cleanup == "fast" || choices.cleanup == "careful"
    }

    /// Selected text is automatic in Clean up and Write it out when AI cleanup is on, and completely
    /// off in Literal mode or when AI cleanup is Off (R2).
    public static func isEnabled(mode: DictationMode, cleanupEnabled: Bool) -> Bool {
        mode != .literal && cleanupEnabled
    }

    /// Editable selections replace in place; read-only selections (e.g. incoming email, webpage, PDF)
    /// copy to the clipboard with a clear pill message instead of sending a dead ⌘V (R4).
    public static func delivery(
        hasSelectedText: Bool,
        isEditable: Bool,
        mode: DictationMode,
        cleaned: Bool = true,
        complete: Bool = true,
        targetUnchanged: Bool = true
    ) -> Delivery {
        guard complete else { return .copyOnly(message: "Selection too long — copied instead") }
        guard targetUnchanged else {
            return .copyOnly(message: hasSelectedText ? "Selection changed — copied instead" : "Copied — press ⌘V")
        }
        guard hasSelectedText else { return .pasteInPlace }
        if isEditable {
            return cleaned ? .pasteInPlace : .copyOnly(message: "Edit failed — your selection is unchanged")
        }
        let message = (mode == .voice && cleaned)
            ? "Reply copied — paste in your reply box"
            : "Copied — press ⌘V"
        return .copyOnly(message: message)
    }

    /// Decides whether the insertion target is still safe to paste into.
    ///
    /// - Selected-text edits overwrite highlighted text, so they require positive proof that the
    ///   original field, range, and text are unchanged (`sameTarget == true`).
    /// - Plain dictations in apps that exposed a verifiable editable caret (`canVerifyCaret == true`)
    ///   also require `sameTarget == true` so switching tabs or moving the cursor won't paste in
    ///   the wrong spot.
    /// - Plain dictations in apps that don't expose editable Accessibility ranges (browsers,
    ///   Electron/contenteditable editors, terminals, custom inputs) still paste into the same app
    ///   as long as no new selection appeared while dictating (`freshHasSelection == false`).
    public static func targetSafeToPaste(
        hasSelectedText: Bool,
        isEditable: Bool,
        canVerifyCaret: Bool,
        sameTarget: Bool,
        freshHasSelection: Bool
    ) -> Bool {
        if hasSelectedText {
            return !isEditable || sameTarget
        }
        if canVerifyCaret {
            return sameTarget
        }
        return !freshHasSelection
    }
}
