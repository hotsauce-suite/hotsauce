import AppKit
import DictateCore

/// Puts a snow cap on the Dock icon while the page says it is winter, and takes it off again
/// (docs/PLAN-seasonal-touches.md S9). Nothing is saved: the page says so again on every load.
@MainActor
enum DockSnow {
    private static var winter = false

    static func set(winter on: Bool) {
        guard on != winter else { return }
        winter = on
        NSApp.applicationIconImage = on ? capped() : nil
    }

    private static func capped() -> NSImage? {
        let base = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
        let size = NSSize(width: 1024, height: 1024)
        return NSImage(size: size, flipped: true) { rect in
            base.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            for shape in SeasonBridge.snowCaps() {
                guard let first = shape.first else { continue }
                let path = NSBezierPath()
                path.move(to: first)
                for point in shape.dropFirst() { path.line(to: point) }
                path.close()
                path.lineJoinStyle = .round
                path.lineWidth = 5
                NSColor(srgbRed: 247 / 255, green: 250 / 255, blue: 1, alpha: 1).setFill()
                path.fill()
                NSColor(srgbRed: 120 / 255, green: 140 / 255, blue: 170 / 255, alpha: 0.43).setStroke()
                path.stroke()
            }
            return true
        }
    }
}
