import AppKit
import DictateCore

/// The Dock icon while the app runs: the look the member picked (docs/PLAN-app-icon.md I6), with
/// a snow cap on top while the page says it is winter (docs/PLAN-seasonal-touches.md S9) or when
/// the look is Winter. The look is kept for the next launch; winter is said again on every load.
/// While the app is quit, macOS shows the bundle's icon.
@MainActor
enum DockIcon {
    private static var winter = false
    private static var look = AppIconBridge.Look.standard

    /// At launch: the look kept from last time, before any page has loaded.
    static func restore() {
        look = AppIconBridge.saved()
        apply()
    }

    static func set(winter on: Bool) {
        guard on != winter else { return }
        winter = on
        apply()
    }

    static func set(look new: AppIconBridge.Look) {
        AppIconBridge.save(new)
        guard new != look else { return }
        look = new
        apply()
    }

    private static func apply() {
        if Brand.isVoice {
            NSApp.applicationIconImage = nil
            return
        }
        let snow = winter || look.palette.snow
        if look == .standard && !snow {
            NSApp.applicationIconImage = nil
            return
        }
        let base: NSImage
        if look == .standard {
            base = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
        } else {
            base = NSImage(size: NSSize(width: 1024, height: 1024))
            base.addRepresentation(ProductMark.appIcon(pixels: 1024, look: look))
        }
        NSApp.applicationIconImage = snow ? capped(base) : base
    }

    private static func capped(_ base: NSImage) -> NSImage {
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
