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

    /// A new dictation fitted to the text around the cursor (SmartSpacing, docs/PLAN-dictate-polish.md
    /// R1). The Accessibility reads can take up to `TextAround.budget`, so they run off the main
    /// thread: the hotkey and the pill never wait on them. Without permission, the text as heard.
    static func fitted(_ text: String, pid: pid_t?) async -> String {
        guard let pid else { return text }
        // Detached, so it runs off the main actor whatever the caller's isolation.
        return await Task.detached(priority: .userInitiated) {
            guard AXIsProcessTrusted() else { return text }
            let around = TextAround.read(pid: pid)
            return SmartSpacing.fit(text, before: around?.before, after: around?.after, keep: SmartSpacing.keptWords())
        }.value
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
