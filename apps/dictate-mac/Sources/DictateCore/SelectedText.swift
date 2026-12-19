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

    /// Base64-encoded UTF-8 value for `X-Hotsauce-Selected-Text`, or nil when empty.
    public static func headerValue(_ raw: String?) -> String? {
        guard let normalized = normalize(raw) else { return nil }
        return Data(normalized.utf8).base64EncodedString()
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
        cleaned: Bool = true
    ) -> Delivery {
        guard hasSelectedText, !isEditable else { return .pasteInPlace }
        let message = (mode == .voice && cleaned)
            ? "Reply copied — paste in your reply box"
            : "Copied — press ⌘V"
        return .copyOnly(message: message)
    }
}
