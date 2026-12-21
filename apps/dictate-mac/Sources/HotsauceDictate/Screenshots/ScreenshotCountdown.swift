import AppKit
import DictateCore

/// The 3-second timer's countdown (docs/PLAN-screenshots.md R17): a round dark badge with the
/// seconds left, near the top of the screen under the pointer. It never takes clicks or keys, so
/// menus and hovers stay open, and it is gone before the screen is grabbed.
@MainActor
final class ScreenshotCountdown {
    private var panel: NSPanel?
    private var label: NSTextField?

    var windowNumbers: Set<Int> { panel.map { [$0.windowNumber] } ?? [] }

    func show(_ seconds: Int) {
        let panel = panel ?? makePanel()
        label?.stringValue = "\(seconds)"
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        if let visible = screen?.visibleFrame {
            let size = panel.frame.size
            panel.setFrameOrigin(NSPoint(x: visible.midX - size.width / 2, y: visible.maxY - size.height - 24))
        }
        panel.orderFrontRegardless()
    }

    func hide() {
        panel?.orderOut(nil)
    }

    private func makePanel() -> NSPanel {
        let side: CGFloat = 64
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: side, height: side),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        // Above open menus, which are what the timer is often for.
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none

        let badge = NSView(frame: NSRect(x: 0, y: 0, width: side, height: side))
        badge.wantsLayer = true
        badge.layer?.backgroundColor = CaptureMarks.pill.cgColor
        badge.layer?.cornerRadius = side / 2
        badge.setAccessibilityLabel("Screenshot timer")

        let label = NSTextField(labelWithString: "")
        label.font = .monospacedDigitSystemFont(ofSize: 30, weight: .semibold)
        label.textColor = CaptureMarks.pillText
        label.alignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        badge.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: badge.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: badge.centerYAnchor),
        ])
        panel.contentView = badge
        self.panel = panel
        self.label = label
        return panel
    }
}
