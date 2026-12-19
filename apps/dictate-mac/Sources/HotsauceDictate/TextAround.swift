import ApplicationServices
import AppKit
import DictateCore

/// The text either side of the cursor — plus any highlighted selection — in the focused element,
/// read with the Accessibility API (SmartSpacing, docs/PLAN-dictate-polish.md R1;
/// Selected text + dictate, docs/PLAN-dictate-selected-text.md R1).
/// Never reads password fields; never logged; never kept.
enum TextAround {
    struct Around: Sendable {
        var before: String
        var after: String
        /// Trimmed highlighted text (<= 4,000 chars), or nil when nothing is highlighted.
        var selected: String?
        /// True when the focused element accepts editing (paste replaces selection); false for
        /// read-only surfaces like incoming emails, web articles, or PDFs.
        var isEditable: Bool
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
        let rawSelected: String? = copy(element, kAXSelectedTextAttribute)
        let selected = SelectedText.normalize(rawSelected)
        let editable = isElementEditable(element)
        guard !late() else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: editable) }
        }
        guard let rangeValue: AXValue = copy(element, kAXSelectedTextRangeAttribute),
              AXValueGetType(rangeValue) == .cfRange else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: editable) }
        }
        var selection = CFRange()
        guard AXValueGetValue(rangeValue, .cfRange, &selection), selection.location >= 0 else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: editable) }
        }

        let start = selection.location
        let end = selection.location + max(selection.length, 0)
        let beforeStart = max(0, start - beforeLimit)
        let total: Int? = copy(element, kAXNumberOfCharactersAttribute)
        guard !late() else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: editable) }
        }
        guard let before = string(element, CFRange(location: beforeStart, length: start - beforeStart)) else {
            guard let total, total <= wholeValueLimit, !late() else {
                return selected.map { Around(before: "", after: "", selected: $0, isEditable: editable) }
            }
            return fromValue(element, start: start, end: end, selected: selected, isEditable: editable)
        }
        guard !late() else {
            return Around(before: before, after: "", selected: selected, isEditable: editable)
        }
        let afterLength = total.map { max(0, min(afterLimit, $0 - end)) } ?? afterLimit
        let after = afterLength > 0 ? (string(element, CFRange(location: end, length: afterLength)) ?? "") : ""
        return Around(before: before, after: after, selected: selected, isEditable: editable)
    }

    /// True when the element can be edited in place (e.g. text box, compose area); false for
    /// read-only surfaces (web pages, Mail message viewer, PDFs).
    private static func isElementEditable(_ element: AXUIElement) -> Bool {
        var valueSettable = DarwinBoolean(false)
        let valueStatus = AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &valueSettable)
        if valueStatus == .success && valueSettable.boolValue {
            return true
        }
        var selectedSettable = DarwinBoolean(false)
        let selectedStatus = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &selectedSettable)
        if selectedStatus == .success && selectedSettable.boolValue {
            return true
        }
        // If Accessibility explicitly answered that the field is not settable (e.g. read-only
        // NSTextView or <textarea readonly>), trust it instead of assuming editability from role.
        if valueStatus == .success || selectedStatus == .success {
            return false
        }
        // Some rich editors (e.g. Electron / Chromium contenteditable) return attributeUnsupported
        // for settable queries even when the role is AXTextArea / AXTextField / AXComboBox.
        if let role: String = copy(element, kAXRoleAttribute) {
            switch role {
            case kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String:
                return true
            default:
                break
            }
        }
        return false
    }

    /// Apps that don't answer the range question often still give the whole value.
    private static func fromValue(_ element: AXUIElement, start: Int, end: Int, selected: String?, isEditable: Bool) -> Around? {
        guard let value: String = copy(element, kAXValueAttribute) else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: isEditable) }
        }
        let text = value as NSString
        guard start <= text.length, end <= text.length else {
            return selected.map { Around(before: "", after: "", selected: $0, isEditable: isEditable) }
        }
        let beforeStart = max(0, start - beforeLimit)
        let before = text.substring(with: NSRange(location: beforeStart, length: start - beforeStart))
        let after = text.substring(with: NSRange(location: end, length: min(afterLimit, text.length - end)))
        return Around(before: before, after: after, selected: selected, isEditable: isEditable)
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
