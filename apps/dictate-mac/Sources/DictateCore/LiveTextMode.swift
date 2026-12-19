import Foundation

/// How words appear while dictating on this Mac (docs/PLAN-live-dictation.md).
public enum LiveTextMode: String, CaseIterable, Codable, Equatable, Sendable {
    /// Words stream live in the floating pill (white for settled, grey for in-progress),
    /// then the final cleaned text is pasted once when you stop.
    case preview
    /// Settled phrases are typed straight into the focused app as you speak.
    case type
    /// Only show the sound meter while dictating, then paste at the end.
    case off

    public static let key = "liveText"

    /// Write it out turns spoken bullet points into a full message, so live typing raw notes into
    /// the target app would be wrong; fall back to the floating preview for that mode.
    public func effective(for dictationMode: DictationMode) -> LiveTextMode {
        if self == .type, dictationMode == .voice { return .preview }
        return self
    }
}

/// Tracks incremental live-typed phrases during a single dictation so each settled phrase is typed
/// once, properly spaced, and only the untyped tail (if any) is appended at finish.
public struct LiveTypingTracker: Equatable, Sendable {
    private static let closingPunctuation: Set<Character> = [",", ".", ";", ":", "!", "?", ")", "]", "}", "”", "’", "…", "%"]

    /// Raw committed transcript prefix already typed into the target app.
    public private(set) var typedRaw = ""
    /// True once at least one live chunk has been emitted.
    public private(set) var typedAny = false
    /// Exact generated text, including the first phrase's smart spacing.
    public private(set) var typedText = ""

    public init() {}

    /// Returns the newly settled chunk to type into the focused app, or nil if nothing new settled.
    public mutating func nextChunk(
        committed: String,
        beforeCursor: String?,
        afterCursor: String?,
        keepWords: Set<String> = [],
        fixes: [WordFix] = [],
        snippets: [VoiceSnippet] = []
    ) -> String? {
        let normalized = Snippets.settledPrefix(of: committed, snippets: snippets)
        guard !normalized.isEmpty else { return nil }
        guard let delta = suffix(of: normalized, after: typedRaw), !delta.isEmpty else { return nil }

        let fixed = Snippets.apply(WordFixes.apply(delta, fixes), snippets)
        let chunk: String
        if !typedAny {
            // Fit the very first phrase to the text before the cursor; pass nil for `after` so no
            // premature trailing space is added before subsequent spoken phrases.
            chunk = SmartSpacing.fit(fixed, before: beforeCursor, after: nil, keep: keepWords)
        } else {
            chunk = join(previous: typedRaw, next: fixed)
        }
        guard !chunk.isEmpty else { return nil }
        typedRaw = normalized
        typedAny = true
        typedText += chunk
        return chunk
    }

    /// At finish, returns any remaining untyped words from `finalRaw`, plus a trailing space if
    /// `afterCursor` continues with a word. Returns nil when nothing was typed live (so the caller
    /// pastes the full cleaned result instead) or when everything was already typed.
    public mutating func remainder(
        finalRaw: String,
        beforeCursor: String?,
        afterCursor: String?,
        keepWords: Set<String> = [],
        fixes: [WordFix] = [],
        snippets: [VoiceSnippet] = []
    ) -> String? {
        guard typedAny else { return nil }
        let normalized = finalRaw.trimmingCharacters(in: .whitespacesAndNewlines)
        var out = ""
        if !normalized.isEmpty, let delta = suffix(of: normalized, after: typedRaw), !delta.isEmpty {
            let fixed = Snippets.apply(WordFixes.apply(delta, fixes), snippets)
            out = join(previous: typedRaw, next: fixed)
            typedRaw = normalized
        }
        // If we are inserting before existing text on the same line, add one trailing space if needed.
        if let nextChar = afterCursor?.first,
           nextChar.isLetter || nextChar.isNumber,
           let lastChar = (out.isEmpty ? typedRaw : out).last,
           !lastChar.isWhitespace {
            out += " "
        }
        typedText += out
        return out.isEmpty ? nil : out
    }

    /// Extracts the newly added portion of `full` after `prefix`, tolerating minor whitespace or
    /// spelling shifts (for example if a stream falls back to batch transcription at the end).
    private func suffix(of full: String, after prefix: String) -> String? {
        if prefix.isEmpty { return full }
        if full.hasPrefix(prefix) {
            return String(full.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let norm: (Substring) -> String = {
            $0.lowercased().trimmingCharacters(in: .punctuationCharacters)
        }
        let fullWords = full.split(whereSeparator: \.isWhitespace)
        let prefixWords = prefix.split(whereSeparator: \.isWhitespace)
        guard fullWords.count > prefixWords.count else { return nil }
        let shared = zip(fullWords, prefixWords).prefix { norm($0.0) == norm($0.1) }.count
        if shared == prefixWords.count {
            return fullWords.dropFirst(shared).joined(separator: " ")
        }
        // Tolerate a minor formatting difference earlier in the prefix (e.g. "2" vs "two") by
        // finding where the last 2 words (or 1 word for a single-word prefix) of `prefix` appear
        // near `prefixWords.count` inside `fullWords`.
        let anchorLen = min(2, prefixWords.count)
        let anchor = prefixWords.suffix(anchorLen).map(norm)
        let searchStart = max(0, prefixWords.count - anchorLen - 2)
        let searchEnd = min(fullWords.count - anchorLen, prefixWords.count + 2)
        if searchStart <= searchEnd {
            for i in searchStart...searchEnd {
                let window = fullWords[i..<(i + anchorLen)].map(norm)
                if window == anchor {
                    let afterAnchor = i + anchorLen
                    return afterAnchor < fullWords.count ? fullWords.dropFirst(afterAnchor).joined(separator: " ") : nil
                }
            }
        }
        return nil
    }

    private func join(previous: String, next: String) -> String {
        guard let first = next.first else { return "" }
        if previous.isEmpty || previous.last?.isWhitespace == true || Self.closingPunctuation.contains(first) {
            return next
        }
        return " " + next
    }
}

/// Trims long live captions from the start so the floating pill stays compact while always showing
/// the newest words and any grey in-progress tail.
public enum LivePreviewText {
    public struct Display: Equatable, Sendable {
        public var committed: String
        public var interim: String
    }

    public static func tail(committed: String, interim: String, maxChars: Int = 140) -> Display {
        let cleanCommitted = committed.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanInterim = interim.trimmingCharacters(in: .whitespacesAndNewlines)
        let sep = (!cleanCommitted.isEmpty && !cleanInterim.isEmpty) ? 1 : 0
        let total = cleanCommitted.count + sep + cleanInterim.count
        guard total > maxChars, maxChars > 4 else {
            return Display(committed: cleanCommitted, interim: cleanInterim)
        }
        // Always prioritize keeping the live grey interim visible.
        if cleanInterim.count >= maxChars - 2 {
            let suffix = trimLeadingWordBoundary(cleanInterim, limit: maxChars - 2)
            return Display(committed: "", interim: "… " + suffix)
        }
        let budgetForCommitted = max(0, maxChars - cleanInterim.count - sep - 2)
        if budgetForCommitted == 0 {
            return Display(committed: "", interim: cleanInterim)
        }
        let trimmed = trimLeadingWordBoundary(cleanCommitted, limit: budgetForCommitted)
        return Display(committed: "… " + trimmed, interim: cleanInterim)
    }

    private static func trimLeadingWordBoundary(_ text: String, limit: Int) -> String {
        guard text.count > limit else { return text }
        let slice = String(text.suffix(limit))
        if let space = slice.firstIndex(where: \.isWhitespace) {
            let next = slice.index(after: space)
            if next < slice.endIndex { return String(slice[next...]) }
        }
        return slice
    }
}
