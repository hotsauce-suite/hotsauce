import Foundation

/// One spoken trigger phrase and the text (single- or multi-line) it expands into
/// (docs/PLAN-dictate-voice-snippets.md, R4).
public struct VoiceSnippet: Codable, Equatable, Sendable {
    public var trigger: String
    public var expansion: String

    public init(trigger: String, expansion: String) {
        self.trigger = trigger
        self.expansion = expansion
    }
}

/// The member's and team's voice snippets, kept on this Mac so offline and direct dictations
/// expand spoken triggers identically to the server (`applySnippets` in `dictation/service.ts`).
public enum Snippets {
    static let key = "dictateVoiceSnippets"

    private static let trailingUrlRegex = try? NSRegularExpression(
        pattern: #"https?://\S+$"#,
        options: [.caseInsensitive]
    )

    private static func absorbsTrailingPeriod(_ expansion: String) -> Bool {
        if expansion.contains("\n") { return true }
        if let last = expansion.last, [".", "!", "?", ":", "/"].contains(last) { return true }
        if let regex = trailingUrlRegex {
            let range = NSRange(location: 0, length: (expansion as NSString).length)
            if regex.firstMatch(in: expansion, range: range) != nil { return true }
        }
        return false
    }

    /// Expands spoken trigger phrases: whole phrases, any capitals, longest first, in one pass so
    /// one expansion never triggers another. Standalone utterances drop a stray trailing period or
    /// comma from speech recognition; inline multi-line, URL, or punctuated expansions absorb a
    /// stray single period immediately after the trigger.
    public static func apply(_ text: String, _ snippets: [VoiceSnippet]) -> String {
        guard !snippets.isEmpty, !text.isEmpty else { return text }
        var byKey: [String: String] = [:]
        for snippet in snippets {
            let key = normalized(snippet.trigger)
            if !key.isEmpty, byKey[key] == nil { byKey[key] = snippet.expansion }
        }
        guard !byKey.isEmpty else { return text }

        // Standalone utterance: check exact match first (for triggers ending in `.`/`,`), then
        // without a single stray ASR trailing period or comma.
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let exact = byKey[normalized(trimmed)] {
            return exact
        }
        if let last = trimmed.last, last == "." || last == "," {
            trimmed.removeLast()
        }
        if let whole = byKey[normalized(trimmed)] {
            return whole
        }

        let alternatives = byKey.keys
            .sorted { $0.count > $1.count }
            .map { NSRegularExpression.escapedPattern(for: $0).replacingOccurrences(of: " ", with: "\\s+") }
        let pattern = "(?<![\\p{L}\\p{N}])(\(alternatives.joined(separator: "|")))(?![\\p{L}\\p{N}])(\\.(?=\\s|$))?"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return text }
        let source = text as NSString
        var out = ""
        var last = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: source.length)) {
            out += source.substring(with: NSRange(location: last, length: match.range.location - last))
            let phraseRange = match.range(at: 1)
            let dotRange = match.range(at: 2)
            let phrase = phraseRange.location != NSNotFound ? source.substring(with: phraseRange) : ""
            let trailingDot = dotRange.location != NSNotFound ? source.substring(with: dotRange) : ""
            if let expansion = byKey[normalized(phrase)] {
                if trailingDot == ".", absorbsTrailingPeriod(expansion) {
                    out += expansion
                } else {
                    out += expansion + trailingDot
                }
            } else {
                out += source.substring(with: match.range)
            }
            last = match.range.location + match.range.length
        }
        out += source.substring(from: last)
        return out
    }

    /// A committed phrase can still be the beginning of a longer trigger. Keep that
    /// suffix pending in the cumulative transcript until another chunk or the final result.
    static func settledPrefix(of text: String, snippets: [VoiceSnippet]) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !snippets.isEmpty, !trimmed.isEmpty else { return trimmed }
        let words = trimmed.split(whereSeparator: \.isWhitespace)
        var end = trimmed.endIndex
        for snippet in snippets {
            let trigger = normalized(snippet.trigger).split(separator: " ")
            guard trigger.count > 1 else { continue }
            for length in stride(from: min(trigger.count - 1, words.count), through: 1, by: -1) {
                let suffix = words.suffix(length)
                guard let first = suffix.first, first.startIndex < end else { break }
                if zip(suffix, trigger).allSatisfy({ $0.0.lowercased() == $0.1 }) {
                    end = first.startIndex
                    break
                }
            }
        }
        return String(trimmed[..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func normalized(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    public static func cached(_ defaults: UserDefaults = .standard) -> [VoiceSnippet] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([VoiceSnippet].self, from: data)) ?? []
    }

    public static func save(_ snippets: [VoiceSnippet], in defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(snippets) { defaults.set(data, forKey: key) }
    }

    /// Another account's snippets aren't this one's.
    public static func forget(_ defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key)
    }
}
