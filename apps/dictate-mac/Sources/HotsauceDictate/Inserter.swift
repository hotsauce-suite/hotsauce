import AppKit
import CoreGraphics
import DictateCore

/// Puts text where the cursor is: on the pasteboard, ⌘V, then the member's own pasteboard back.
enum Inserter {
    enum Outcome {
        case pasted
        /// Left on the clipboard: no Accessibility, or the member moved to another app.
        case copied
    }

    /// How long the target app gets to read the pasteboard before it is put back. Electron apps
    /// (Slack, VS Code) can take a while; restoring too soon would paste the old clipboard.
    static let restoreDelay: TimeInterval = 1.0
    /// Marks the events Hotsauce Dictate posts, so its own key tap ignores them.
    static let syntheticMarker: Int64 = 0x4844_4354 // "HDCT"

    /// Reads the text around the cursor off the main thread so it can run concurrently while speech
    /// recognition and cleanup finish (hiding up to `TextAround.budget` of AX IPC latency).
    static func readAround(pid: pid_t?) async -> TextAround.Around? {
        guard let pid else { return nil }
        return await Task.detached(priority: .userInitiated) {
            guard AXIsProcessTrusted() else { return nil }
            return TextAround.read(pid: pid)
        }.value
    }

    /// Fits `text` using a previously read cursor context.
    static func fit(_ text: String, around: TextAround.Around?) -> String {
        SmartSpacing.fit(text, before: around?.before, after: around?.after, keep: SmartSpacing.keptWords())
    }

    /// A new dictation fitted to the text around the cursor (SmartSpacing, docs/PLAN-dictate-polish.md
    /// R1). The Accessibility reads can take up to `TextAround.budget`, so they run off the main
    /// thread: the hotkey and the pill never wait on them. Without permission, the text as heard.
    static func fitted(_ text: String, pid: pid_t?) async -> String {
        let around = await readAround(pid: pid)
        return fit(text, around: around)
    }

    /// Pasting from the history puts the text in as it was kept; a new dictation is `fitted` first.
    static func insert(_ text: String, into target: NSRunningApplication?) -> Outcome {
        let pasteboard = NSPasteboard.general
        let frontmost = NSWorkspace.shared.frontmostApplication
        let sameApp = target == nil || frontmost?.processIdentifier == target?.processIdentifier
        guard Permissions.accessibilityGranted, sameApp else {
            copy(text)
            return .copied
        }
        let snapshot = PasteboardSnapshot.capture(pasteboard)
        let ours = PasteboardSnapshot.write(text, to: pasteboard)
        postCommandV()
        DispatchQueue.main.asyncAfter(deadline: .now() + restoreDelay) {
            snapshot.restore(to: pasteboard, ifUnchangedSince: ours)
        }
        return .pasted
    }

    /// Types a settled phrase directly into the target app without touching the clipboard, for
    /// live typing while speaking (docs/PLAN-live-dictation.md). Returns false if Accessibility is
    /// missing or the member switched to another app.
    @discardableResult
    static func typeLive(_ text: String, into target: NSRunningApplication?) -> Bool {
        guard !text.isEmpty else { return true }
        let frontmost = NSWorkspace.shared.frontmostApplication
        let sameApp = target == nil || frontmost?.processIdentifier == target?.processIdentifier
        guard Permissions.accessibilityGranted, sameApp else { return false }
        let source = CGEventSource(stateID: .combinedSessionState)
        let units = Array(text.utf16)
        // CGEventKeyboardSetUnicodeString safely accepts up to 20 UTF-16 code units per event.
        var index = 0
        while index < units.count {
            var end = min(units.count, index + 20)
            if end < units.count, (0xD800...0xDBFF).contains(units[end - 1]), end - 1 > index {
                end -= 1
            }
            var slice = Array(units[index..<end])
            let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)
            let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
            for event in [down, up] {
                event?.flags = []
                event?.setIntegerValueField(.eventSourceUserData, value: syntheticMarker)
                event?.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            }
            down?.post(tap: .cghidEventTap)
            up?.post(tap: .cghidEventTap)
            index = end
        }
        return true
    }

    /// Return, after a paste, to send what was dictated (docs/PLAN-dictate-send-and-sounds.md, R9).
    /// Marked like the ⌘V so the key tap lets it through.
    static func pressReturn() {
        let source = CGEventSource(stateID: .combinedSessionState)
        let returnKey: CGKeyCode = 36
        let down = CGEvent(keyboardEventSource: source, virtualKey: returnKey, keyDown: true)
        let up = CGEvent(keyboardEventSource: source, virtualKey: returnKey, keyDown: false)
        for event in [down, up] {
            // No modifiers: a ⇧ still held (⇧ to send) would make it Shift-Return, a new line.
            event?.flags = []
            event?.setIntegerValueField(.eventSourceUserData, value: syntheticMarker)
        }
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
    }

    /// A key the dictation tap swallowed that then did nothing (the main thread had moved on), put
    /// back so the front app still gets it (docs/PLAN-fast-shortcut.md, R3).
    static func repost(keyCode: Int64, flags: CGEventFlags) {
        let source = CGEventSource(stateID: .combinedSessionState)
        let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(keyCode), keyDown: true)
        let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(keyCode), keyDown: false)
        for event in [down, up] {
            event?.flags = flags
            event?.setIntegerValueField(.eventSourceUserData, value: syntheticMarker)
        }
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
    }

    /// Plain copy, for the member to paste themselves (and for "click to copy" in the menu).
    static func copy(_ text: String) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }

    /// ⌘V with exactly the Command flag, whatever modifiers are still held.
    private static func postCommandV() {
        let source = CGEventSource(stateID: .combinedSessionState)
        let vKey: CGKeyCode = 9
        let down = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: true)
        let up = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: false)
        for event in [down, up] {
            event?.flags = .maskCommand
            event?.setIntegerValueField(.eventSourceUserData, value: syntheticMarker)
        }
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
    }
}
