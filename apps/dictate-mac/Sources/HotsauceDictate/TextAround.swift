import ApplicationServices
import AppKit

/// The text either side of the cursor in the focused text field, read with the Accessibility API
/// just before a paste, so the dictation can fit in (SmartSpacing, docs/PLAN-dictate-polish.md
/// R1). Nil whenever the app won't say (many Electron apps and terminals): the text then goes in
/// as heard. Never logged; never kept.
enum TextAround {
    struct Around {
        var before: String
        var after: String
    }

    /// How much is read each side: enough for the line the cursor is on.
    static let beforeLimit = 200
    static let afterLimit = 80

    static func read(pid: pid_t?) -> Around? {
        guard let pid else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        guard let element: AXUIElement = copy(app, kAXFocusedUIElementAttribute) else { return nil }
        AXUIElementSetMessagingTimeout(element, 0.15)
        // Never read a password field.
        if let role: String = copy(element, kAXRoleAttribute), role == "AXSecureTextField" { return nil }
        if let subrole: String = copy(element, kAXSubroleAttribute), subrole == (kAXSecureTextFieldSubrole as String) { return nil }
        guard let rangeValue: AXValue = copy(element, kAXSelectedTextRangeAttribute),
              AXValueGetType(rangeValue) == .cfRange else { return nil }
        var selection = CFRange()
        guard AXValueGetValue(rangeValue, .cfRange, &selection), selection.location >= 0 else { return nil }

        let start = selection.location
        let end = selection.location + max(selection.length, 0)
        let beforeStart = max(0, start - beforeLimit)
        guard let before = string(element, CFRange(location: beforeStart, length: start - beforeStart)) else {
            return fromValue(element, start: start, end: end)
        }
        let total: Int? = copy(element, kAXNumberOfCharactersAttribute)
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
