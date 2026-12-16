import Foundation

/// On-device mirror of the server's plain-utterance cleanup shortcut (`skipsCleanup` and
/// `tidyShort` in `apps/server/src/dictation/service.ts`). When the downloaded speech model
/// produces a clean, punctuated utterance that needs no LLM edits, the Mac skips the server
/// round-trip completely (0 ms network / LLM) and applies dictionary casing and chat style locally.
public enum LocalCleanup {
    public static let plainUtteranceWords = 40
    public static let otherLanguageWords = 3
    public static let unendedWords = 8
    public static let unbrokenWords = 25

    private static let gap = "[\\s,.;:!?-]+"

    private static let cueWords: [String] = [
        // fillers
        "um+", "uh+", "erm", "er", "hmm+", "you\(gap)know",
        // self-corrections
        "i\(gap)mean", "i\(gap)meant", "no\(gap)wait", "wait\(gap)no",
        "scratch\(gap)that", "strike\(gap)that", "delete\(gap)that",
        "never\(gap)mind", "make\(gap)that", "or\(gap)rather",
        "actually", "sorry", "let\(gap)me\(gap)rephrase", "correction",
        // spoken formatting and symbols
        "new\(gap)(?:line|paragraph)", "bullet", "numbered", "period",
        "full\(gap)stop", "comma", "colon", "semicolon", "question\(gap)mark",
        "exclamation", "(?:open|close)\(gap)(?:quote|paren|bracket)",
        "dash", "hyphen", "slash", "underscore", "hashtag", "at\(gap)sign",
        "dot\(gap)(?:com|org|net|io|app|co)",
        // lists
        "first(?:ly)?", "second(?:ly)?", "third(?:ly)?",
        "number\(gap)(?:one|two)", "step\(gap)(?:one|two)",
    ]

    private static let cleanupCues = try! NSRegularExpression(
        pattern: "(?<![\\p{L}\\p{N}])(?:\(cueWords.joined(separator: "|")))(?![\\p{L}\\p{N}])",
        options: [.caseInsensitive]
    )

    private static let repeatedWord = try! NSRegularExpression(
        pattern: "(?<![\\p{L}\\p{N}])(\\p{L}+)[\\s,]+\\1(?![\\p{L}\\p{N}])",
        options: [.caseInsensitive]
    )

    private static let sentenceStop = try! NSRegularExpression(
        pattern: "[?!…]|\\.(?=\\s|$)",
        options: []
    )

    private static let clauseBreak = try! NSRegularExpression(
        pattern: "[,;:!?…\\u{2014}]|\\.(?=\\s|$)",
        options: []
    )

    private static let chatBundles: Set<String> = [
        "com.tinyspeck.slackmacgap",
        "com.apple.MobileSMS",
        "net.whatsapp.WhatsApp",
        "desktop.WhatsApp",
        "com.hnc.Discord",
        "ru.keepcoder.Telegram",
        "org.whispersystems.signal-desktop",
    ]

    private static let chatNames: [String] = [
        "slack", "messages", "whatsapp", "discord", "telegram", "signal", "ember",
    ]

    public static func wordCount(_ text: String) -> Int {
        text.split(whereSeparator: \.isWhitespace).count
    }

    public static func hasNoSpaceScript(_ text: String) -> Bool {
        text.unicodeScalars.contains { scalar in
            switch scalar.value {
            case 0x0E00...0x0E7F, // Thai
                 0x3040...0x309F, // Hiragana
                 0x30A0...0x30FF, // Katakana
                 0x31F0...0x31FF, // Katakana phonetic extensions
                 0x3400...0x4DBF, // CJK Extension A
                 0x4E00...0x9FFF, // CJK Unified Ideographs
                 0xF900...0xFAFF, // CJK Compatibility Ideographs
                 0x20000...0x2FA1F: // CJK Extensions B-F
                return true
            default:
                return false
            }
        }
    }

    public static func hasNonASCIILetter(_ text: String) -> Bool {
        text.unicodeScalars.contains { !$0.isASCII && $0.properties.isAlphabetic }
    }

    /// Mirrors `thinPunctuation` in `apps/server/src/dictation/service.ts`.
    public static func thinPunctuation(_ raw: String) -> Bool {
        let source = raw as NSString
        let fullRange = NSRange(location: 0, length: source.length)
        if wordCount(raw) >= unendedWords, sentenceStop.firstMatch(in: raw, range: fullRange) == nil {
            return true
        }
        var last = 0
        for match in clauseBreak.matches(in: raw, range: fullRange) {
            let segment = source.substring(with: NSRange(location: last, length: match.range.location - last))
            if wordCount(segment) >= unbrokenWords { return true }
            last = match.range.location + match.range.length
        }
        let tail = source.substring(from: last)
        return wordCount(tail) >= unbrokenWords
    }

    /// Whether an on-device transcript can skip the server cleanup LLM call.
    /// Legacy Apple Speech (`engine == .apple`) only skips very short utterances (<= 3 words);
    /// the downloaded Cohere model (`engine == .model`) punctuates and drops fillers itself,
    /// so plain English utterances up to 40 words skip the LLM just like Deepgram.
    public static func skipsCleanup(_ raw: String, language: String? = nil, engine: OfflineEngine) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        let words = hasNoSpaceScript(trimmed) ? Int(ceil(Double(trimmed.count) / 2.0)) : wordCount(trimmed)
        let fullRange = NSRange(location: 0, length: (trimmed as NSString).length)
        let repeated = repeatedWord.firstMatch(in: trimmed, range: fullRange) != nil
        if engine == .apple {
            return words <= otherLanguageWords && !repeated
        }
        let englishLanguage: Bool
        if let language {
            let lower = language.lowercased()
            englishLanguage = lower == "en" || lower.hasPrefix("en-") || lower.hasPrefix("en_")
        } else {
            englishLanguage = true
        }
        let english = englishLanguage && !hasNonASCIILetter(trimmed)
        let limit = english ? plainUtteranceWords : otherLanguageWords
        return words <= limit
            && cleanupCues.firstMatch(in: trimmed, range: fullRange) == nil
            && !repeated
            && !(english && thinPunctuation(trimmed))
    }

    /// Whether the target app uses chat styling (no trailing period on a single short sentence).
    public static func isChatApp(name: String?, bundle: String?) -> Bool {
        if let bundle = bundle?.trimmingCharacters(in: .whitespacesAndNewlines), chatBundles.contains(bundle) {
            return true
        }
        guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !name.isEmpty else {
            return false
        }
        for candidate in chatNames {
            if name == candidate { return true }
            let escaped = NSRegularExpression.escapedPattern(for: candidate)
            if let regex = try? NSRegularExpression(pattern: "(^|[^a-z])\(escaped)([^a-z]|$)"),
               regex.firstMatch(in: name, range: NSRange(location: 0, length: (name as NSString).length)) != nil {
                return true
            }
        }
        return false
    }

    /// Mirrors `tidyShort` on the server: dictionary capitalization and chat trailing-period drop.
    public static func tidyShort(_ raw: String, appName: String?, appBundle: String?, dictionary: [String]) -> String {
        var text = raw
        if !dictionary.isEmpty, !text.isEmpty {
            var byKey: [String: String] = [:]
            for word in dictionary {
                let key = word.lowercased()
                if !key.isEmpty, byKey[key] == nil { byKey[key] = word }
            }
            if !byKey.isEmpty {
                let alternatives = byKey.keys
                    .sorted { $0.count > $1.count }
                    .map { NSRegularExpression.escapedPattern(for: $0) }
                let pattern = "(?<![\\p{L}\\p{N}])(\(alternatives.joined(separator: "|")))(?![\\p{L}\\p{N}])"
                if let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) {
                    let source = text as NSString
                    var out = ""
                    var last = 0
                    for match in regex.matches(in: text, range: NSRange(location: 0, length: source.length)) {
                        out += source.substring(with: NSRange(location: last, length: match.range.location - last))
                        let found = source.substring(with: match.range)
                        out += byKey[found.lowercased()] ?? found
                        last = match.range.location + match.range.length
                    }
                    out += source.substring(from: last)
                    text = out
                }
            }
        }
        if isChatApp(name: appName, bundle: appBundle),
           text.hasSuffix("."),
           !text.dropLast().contains(where: { $0 == "." || $0 == "!" || $0 == "?" }) {
            text = String(text.dropLast())
        }
        return text
    }
}
