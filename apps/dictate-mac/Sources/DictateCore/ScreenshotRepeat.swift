import CoreGraphics
import Foundation

// Repeat the last area and the 3-second timer (docs/PLAN-screenshots.md R16, R17). Pure, so the
// rules are tested; the overlay, the menus and the countdown panel only call them.

/// The last area dragged in the overlay, in global points, kept across launches.
public struct LastCaptureArea: Equatable, Sendable {
    public static let key = "screenshotLastArea"
    /// Smaller than this either way isn't worth repeating (a stray click is never an area anyway).
    static let smallest: CGFloat = 4

    public var rect: CGRect

    public init(rect: CGRect) {
        self.rect = rect.standardized
    }

    /// Only a dragged area is remembered: clicking a window or the desktop leaves the last area as it was.
    public static func remember(_ selection: CaptureSelection, in defaults: UserDefaults) {
        // A slip of a few points never replaces a good area.
        guard selection.kind == .area, selection.rect.width >= smallest, selection.rect.height >= smallest else { return }
        LastCaptureArea(rect: selection.rect).store(in: defaults)
    }

    public static func load(_ defaults: UserDefaults) -> LastCaptureArea? {
        guard let numbers = defaults.array(forKey: key) as? [Double], numbers.count == 4,
              numbers.allSatisfy(\.isFinite)
        else { return nil }
        let area = LastCaptureArea(rect: CGRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3]))
        return area.rect.width >= smallest && area.rect.height >= smallest ? area : nil
    }

    public func store(in defaults: UserDefaults) {
        defaults.set([rect.minX, rect.minY, rect.width, rect.height].map { Double($0) }, forKey: Self.key)
    }

    /// The display that holds most of the area, and the area trimmed to it. Nil when no display
    /// holds enough of it (the screen it was on is unplugged).
    public func selection(on displays: [CaptureDisplay]) -> (display: Int, selection: CaptureSelection)? {
        var best: (display: Int, rect: CGRect, size: CGFloat)?
        for (index, display) in displays.enumerated() {
            let part = rect.intersection(display.frame)
            guard !part.isNull, part.width >= Self.smallest, part.height >= Self.smallest else { continue }
            let size = part.width * part.height
            if size > (best?.size ?? 0) { best = (index, part, size) }
        }
        guard let best else { return nil }
        return (best.display, CaptureSelection(kind: .area, rect: best.rect))
    }
}

/// The timer before a capture: a countdown, then the usual overlay.
public enum ScreenshotTimer {
    public static let seconds = 3

    /// The numbers shown, one a second: 3, 2, 1.
    public static var countdown: [Int] { Array((1...seconds).reversed()) }
}
