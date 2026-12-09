import Foundation

/// Fits dictated text to the text around the cursor (docs/PLAN-dictate-polish.md, R1 to R6):
/// a space after a word and none after a space; lower case and no closing full stop in the middle
/// of a sentence. The same rules, with the same cases (Tests/fixtures/smart-spacing.json), are
/// `fitDictation` in apps/web/src/lib/smartSpacing.ts.
public enum SmartSpacing {
    /// `before` and `after`: the text either side of the cursor, as much as could be read (a line
    /// or two is plenty), or nil when the app wouldn't say. `keep`: words always written with
    /// their capitals (the member's and the team's word lists).
    public static func fit(_ text: String, before: String?, after: String?, keep: Set<String> = []) -> String {
        guard let before else { return text }
        var body = trimmed(text)
        guard !body.isEmpty else { return "" }

        let context = Context.of(before)
        let last = before.last
        let first = body.first!

        if context == .middle {
            body = lowercasingFirstWord(body, keep: keep)
            if continuesOnSameLine(after) { body = droppingClosingFullStop(body) }
        }

        var lead = ""
        if let last, !isSpace(last), !isNewline(last), !opens(last, after: before.dropLast().last), !closing.contains(first),
           !isCJK(last), !isCJK(first) {
            lead = " "
        }
        var trail = ""
        if let next = after?.first, next.isLetter || next.isNumber, !isCJK(next), !isCJK(body.last!) {
            trail = " "
        }
        return lead + body + trail
    }

    /// Where the cursor is, judged from the text before it.
    enum Context: Equatable {
        /// The start of the field, a line, a bullet, a quotation or a sentence.
        case start
        case middle

        static func of(_ before: String) -> Context {
            guard let last = before.last else { return .start }
            if isNewline(last) { return .start }
            if opens(last, after: before.dropLast().last) { return brackets.contains(last) || "/@#".contains(last) ? .middle : .start }
            let line = String(before.split(omittingEmptySubsequences: false, whereSeparator: isNewline).last ?? Substring(before))
            var trimmedLine = Substring(trimmedSpaces(line))
            if trimmedLine.isEmpty || isBullet(String(trimmedLine)) { return .start }
            // A sentence that ended inside quotes or brackets: `He said "Stop."` or `(done.)`.
            while let mark = trimmedLine.last, closers.contains(mark) { trimmedLine = trimmedLine.dropLast() }
            guard let mark = trimmedLine.last else { return .start }
            if sentenceEnds.contains(mark) || isCJK(mark) { return .start }
            return .middle
        }
    }

    /// Days and months keep their capitals ("May" is left out: it is also a verb). The same list
    /// is `ALWAYS_CAPITAL` on the web.
    static let alwaysCapital: Set<String> = [
        "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
        "January", "February", "March", "April", "June", "July", "August", "September", "October", "November", "December",
    ]
    static let sentenceEnds: Set<Character> = [".", "!", "?", "…", "。", "！", "？"]
    static let brackets: Set<Character> = ["(", "[", "{"]
    /// Quotes that only ever open. Straight quotes open after a space or at the start, and close otherwise.
    static let quotes: Set<Character> = ["“", "‘", "«", "„"]
    static let straightQuotes: Set<Character> = ["\"", "'"]
    static let closers: Set<Character> = [")", "]", "}", "”", "’", "»", "\"", "'"]
    static let closing: Set<Character> = [",", ".", ";", ":", "!", "?", ")", "]", "}", "”", "’", "…", "%"]

    /// Whether this character opens something, so no space follows it. `previous`: the character before it.
    static func opens(_ c: Character, after previous: Character?) -> Bool {
        if brackets.contains(c) || quotes.contains(c) || c == "/" || c == "@" || c == "#" { return true }
        if straightQuotes.contains(c) { return previous.map(isSpace) ?? true }
        return false
    }

    /// Spaces, tabs and the invisible U+FEFF, which browsers often report; never a new line.
    static func isSpace(_ c: Character) -> Bool {
        (c.isWhitespace && !isNewline(c)) || c == "\u{FEFF}"
    }

    /// The same new lines as the web: \n, \r, \v, \f, U+0085, U+2028, U+2029.
    static func isNewline(_ c: Character) -> Bool {
        c == "\n" || c == "\r" || c == "\r\n" || c == "\u{0B}" || c == "\u{0C}" || c == "\u{85}" || c == "\u{2028}" || c == "\u{2029}"
    }

    static func trimmedSpaces(_ s: String) -> String {
        var sub = Substring(s)
        while let c = sub.first, isSpace(c) { sub = sub.dropFirst() }
        while let c = sub.last, isSpace(c) { sub = sub.dropLast() }
        return String(sub)
    }

    static func trimmed(_ s: String) -> String {
        var sub = Substring(s)
        while let c = sub.first, isSpace(c) || isNewline(c) { sub = sub.dropFirst() }
        while let c = sub.last, isSpace(c) || isNewline(c) { sub = sub.dropLast() }
        return String(sub)
    }

    static func isBullet(_ line: String) -> Bool {
        if ["-", "*", "•", "–", "—", ">"].contains(line) { return true }
        // "1." or "2)" on its own
        guard let mark = line.last, mark == "." || mark == ")" else { return false }
        let digits = line.dropLast()
        return !digits.isEmpty && digits.count <= 3 && digits.allSatisfy(\.isNumber)
    }

    static func isCJK(_ c: Character) -> Bool {
        guard let scalar = c.unicodeScalars.first else { return false }
        switch scalar.value {
        case 0x3000...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0xFF00...0xFFEF, 0xAC00...0xD7AF: return true
        default: return false
        }
    }

    /// Something follows on this line: the sentence carries on past the cursor.
    static func continuesOnSameLine(_ after: String?) -> Bool {
        guard let after else { return false }
        for c in after {
            if isNewline(c) { return false }
            if !isSpace(c) { return true }
        }
        return false
    }

    /// One closing full stop goes; "?", "!" and "..." stay, and so does a full stop on its own.
    static func droppingClosingFullStop(_ text: String) -> String {
        guard text.count > 1, text.hasSuffix("."), !text.hasSuffix(".."), !text.hasSuffix("…") else { return text }
        return String(text.dropLast())
    }

    /// The first word in lower case, unless it is "I", an acronym ("API", "U.S."), a mixed-case
    /// name, a day or month, or a word (or the start of a phrase) from the lists.
    static func lowercasingFirstWord(_ text: String, keep: Set<String>) -> String {
        guard let start = text.firstIndex(where: \.isLetter) else { return text }
        let end = text[start...].firstIndex(where: { isSpace($0) || isNewline($0) }) ?? text.endIndex
        let word = text[start..<end]
        let core = String(word.prefix(while: { $0.isLetter || $0.isNumber || $0 == "-" }))
        guard let initial = core.first, initial.isUppercase else { return text }
        if word.dropFirst().contains(where: \.isUppercase) { return text }
        if core == "I" { return text }
        if alwaysCapital.contains(core) || keep.contains(core) || keep.contains(String(word)) { return text }
        let rest = text[start...]
        if keep.contains(where: { $0.contains(" ") && rest.hasPrefix($0) }) { return text }
        var out = text
        out.replaceSubrange(start...start, with: String(initial).lowercased())
        return out
    }

    // MARK: Words to keep

    static let keepKey = "dictateKeepCase"

    /// The member's and the team's words, kept for the next dictation (they come with the choices).
    public static func remember(words: [String], in defaults: UserDefaults = .standard) {
        defaults.set(Array(Set(words)).sorted(), forKey: keepKey)
    }

    public static func keptWords(_ defaults: UserDefaults = .standard) -> Set<String> {
        Set(defaults.stringArray(forKey: keepKey) ?? [])
    }

    public static func forget(_ defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: keepKey)
    }
}
