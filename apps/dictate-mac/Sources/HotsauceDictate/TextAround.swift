import ApplicationServices
import AppKit
import DictateCore

/// The text either side of the cursor — plus any highlighted selection — in the focused element,
/// read with the Accessibility API (SmartSpacing, docs/PLAN-dictate-polish.md R1;
/// Selected text + dictate, docs/PLAN-dictate-selected-text.md R1).
/// Never reads password fields; never logged; never kept.
enum TextAround {
    /// AXUIElement is retained only as an immutable identity for CFEqual. All AX reads
    /// use a newly obtained focused element on the background task.
    struct Around: @unchecked Sendable {
        let element: AXUIElement
        var range: NSRange?
        let rawSelection: String?
        var incomplete: Bool
        var hasSelection: Bool { incomplete || rawSelection != nil }
        /// True when Accessibility gave enough information (an editable field with a known caret or
        /// selection range) to prove whether the target changed before pasting.
        var canVerifyTarget: Bool { isEditable && !incomplete && range != nil }

        /// Verify the field and untouched text around the original selection or insertion point.
        func sameTarget(in current: Around?) -> Bool {
            guard let current, !incomplete, isEditable, current.isEditable, !current.incomplete,
                  before.utf16.elementsEqual(current.before.utf16),
                  after.utf16.elementsEqual(current.after.utf16) else { return false }
            return SelectedText.unchanged(
                sameField: CFEqual(element, current.element), original: rawSelection, range: range,
                current: current.rawSelection, currentRange: current.range
            )
        }

        func containsInsertion(_ text: String, in current: Around?) -> Bool {
            guard let current, let range, let caret = current.range,
                  current.isEditable, !current.hasSelection, caret.length == 0,
                  after.utf16.elementsEqual(current.after.utf16),
                  range.location <= Int.max - text.utf16.count,
                  caret.location == range.location + text.utf16.count,
                  CFEqual(element, current.element) else { return false }
            let expected = (before + text) as NSString
            let suffix = expected.substring(from: max(0, expected.length - TextAround.beforeLimit))
            return !suffix.isEmpty && current.before.utf16.elementsEqual(suffix.utf16)
        }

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
        let oversized = (rawSelected?.utf16.count ?? 0) > SelectedText.maxLength
        let raw = oversized || rawSelected?.isEmpty == true ? nil : rawSelected
        var result = Around(
            element: element, range: nil, rawSelection: raw, incomplete: oversized,
            before: "", after: "", selected: SelectedText.editableContext(raw),
            isEditable: isElementEditable(element)
        )
        guard !late(), let value: AXValue = copy(element, kAXSelectedTextRangeAttribute),
              AXValueGetType(value) == .cfRange else { return result }
        var selection = CFRange()
        guard AXValueGetValue(value, .cfRange, &selection), selection.location >= 0, selection.length >= 0,
              selection.length <= Int.max - selection.location else { return result }
        let start = selection.location
        let end = start + selection.length
        result.range = NSRange(location: start, length: selection.length)
        if selection.length != (raw?.utf16.count ?? 0) {
            result.incomplete = true
            result.selected = nil
        }
        guard !late() else { return result }
        let beforeStart = max(0, start - beforeLimit)
        let total: Int? = copy(element, kAXNumberOfCharactersAttribute)
        guard !late() else { return result }
        if let before = string(element, CFRange(location: beforeStart, length: start - beforeStart)) {
            result.before = before
            guard !late() else { return result }
            let afterLength = total.map { max(0, min(afterLimit, $0 - end)) } ?? afterLimit
            result.after = afterLength > 0 ? (string(element, CFRange(location: end, length: afterLength)) ?? "") : ""
        } else if let total, total <= wholeValueLimit, !late(),
                  let value: String = copy(element, kAXValueAttribute) {
            let text = value as NSString
            guard end <= text.length else { return result }
            result.before = text.substring(with: NSRange(location: beforeStart, length: start - beforeStart))
            result.after = text.substring(with: NSRange(location: end, length: min(afterLimit, text.length - end)))
        }
        return result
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
