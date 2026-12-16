import ApplicationServices
import AppKit

/// The text either side of the cursor in the focused text field, read with the Accessibility API
/// just before a paste, so the dictation can fit in (SmartSpacing, docs/PLAN-dictate-polish.md
/// R1). Nil whenever the app won't say (many Electron apps and terminals): the text then goes in
/// as heard. Never logged; never kept.
enum TextAround {
    struct Around: Sendable {
        var before: String
        var after: String
    }

    /// How much is read each side: enough for the line the cursor is on.
    static let beforeLimit = 200
    static let afterLimit = 80
    /// A field longer than this isn't copied whole when the app won't give a range (a big document).
    static let wholeValueLimit = 20_000
    /// The paste never waits longer than this for the app to answer.
    static let budget: TimeInterval = 0.25

    static func read(pid: pid_t?) -> Around? {
        guard let pid else { return nil }
        let began = ProcessInfo.processInfo.systemUptime
        let late = { ProcessInfo.processInfo.systemUptime - began > budget }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.1)
        guard let element: AXUIElement = copy(app, kAXFocusedUIElementAttribute) else { return nil }
        AXUIElementSetMessagingTimeout(element, 0.1)
        // Never read a password field. A field that has no subrole says so; one that didn't answer
        // (a timeout) isn't read at all.
        var subrole: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole) {
        case .success:
            if (subrole as? String) == (kAXSecureTextFieldSubrole as String) { return nil }
        case .noValue, .attributeUnsupported:
            break
        default:
            return nil
        }
        guard !late() else { return nil }
        guard let rangeValue: AXValue = copy(element, kAXSelectedTextRangeAttribute),
              AXValueGetType(rangeValue) == .cfRange else { return nil }
        var selection = CFRange()
        guard AXValueGetValue(rangeValue, .cfRange, &selection), selection.location >= 0 else { return nil }

        let start = selection.location
        let end = selection.location + max(selection.length, 0)
        let beforeStart = max(0, start - beforeLimit)
        let total: Int? = copy(element, kAXNumberOfCharactersAttribute)
        guard !late() else { return nil }
        guard let before = string(element, CFRange(location: beforeStart, length: start - beforeStart)) else {
            guard let total, total <= wholeValueLimit, !late() else { return nil }
            return fromValue(element, start: start, end: end)
        }
        guard !late() else { return nil }
        let afterLength = total.map { max(0, min(afterLimit, $0 - end)) } ?? afterLimit
        let after = afterLength > 0 ? (string(element, CFRange(location: end, length: afterLength)) ?? "") : ""
        return Around(before: before, after: after)
    }

    /// Apps that don't answer the range question often still give the whole value.
    private static func fromValue(_ element: AXUIElement, start: Int, end: Int) -> Around? {
        guard let value: String = copy(element, kAXValueAttribute) else { return nil }
        let text = value as NSString
        guard start <= text.length, end <= text.length else { return nil }
        let beforeStart = max(0, start - beforeLimit)
        let before = text.substring(with: NSRange(location: beforeStart, length: start - beforeStart))
        let after = text.substring(with: NSRange(location: end, length: min(afterLimit, text.length - end)))
        return Around(before: before, after: after)
    }

    private static func string(_ element: AXUIElement, _ range: CFRange) -> String? {
        guard range.length >= 0 else { return nil }
        if range.length == 0 { return "" }
        var cfRange = range
        guard let parameter = AXValueCreate(.cfRange, &cfRange) else { return nil }
        var value: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(element, kAXStringForRangeParameterizedAttribute as CFString, parameter, &value) == .success else { return nil }
        return value as? String
    }

    private static func copy<T>(_ element: AXUIElement, _ attribute: String) -> T? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success, let value else { return nil }
        if T.self == AXUIElement.self {
            guard CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
            return (value as! T)
        }
        if T.self == AXValue.self {
            guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
            return (value as! T)
        }
        if T.self == Int.self { return (value as? NSNumber)?.intValue as? T }
        return value as? T
    }
}
