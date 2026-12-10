import CoreGraphics
import Foundation

/// Seasonal touches (docs/PLAN-seasonal-touches.md S9): in winter the Dock icon wears a snow cap.
/// The page decides when it is winter (dates, hemisphere, the member's Auto / Still / Off choice)
/// and posts `hotsauceSeason.postMessage({winter: true|false})`; the app only draws.
/// Pure: the message and the snow's outline, tested without AppKit.
public enum SeasonBridge {
    public static let handlerName = "hotsauceSeason"

    /// The page's `{winter: true|false}`; nil for anything else.
    public static func parse(_ body: Any?) -> Bool? {
        guard let dict = body as? [String: Any], let winter = dict["winter"] as? Bool else { return nil }
        return winter
    }

    /// The icon's tile on the 1024-point macOS icon grid (y grows downward).
    public static let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    static let tileRadius: CGFloat = 185

    /// The tile's top edge at `x`, following its rounded corners.
    static func tileTop(_ x: CGFloat) -> CGFloat {
        let left = tile.minX + tileRadius, right = tile.maxX - tileRadius
        let center: CGFloat
        if x < left { center = left } else if x > right { center = right } else { return tile.minY }
        let dx = x - center
        return tile.minY + tileRadius - (max(0, tileRadius * tileRadius - dx * dx)).squareRoot()
    }

    /// One drift: a soft mound above `base` and a wavy underside with a few drips.
    static func mound(
        from x0: CGFloat, to x1: CGFloat, base: (CGFloat) -> CGFloat, height: CGFloat, thickness: CGFloat,
        drips: [(x: CGFloat, depth: CGFloat, width: CGFloat)]
    ) -> [CGPoint] {
        let steps = Int((x1 - x0) / 6)
        var top: [CGPoint] = [], bottom: [CGPoint] = []
        for i in 0...steps {
            let x = x0 + (x1 - x0) * CGFloat(i) / CGFloat(steps)
            let t = (x - x0) / (x1 - x0)
            let bulge = pow(sin(.pi * t), 0.45)
            let edge = base(x)
            top.append(CGPoint(x: x, y: edge - height * bulge - 3 * sin(x / 23) * bulge))
            let drip = drips.reduce(CGFloat(0)) { sum, d in sum + d.depth * exp(-pow((x - d.x) / d.width, 2)) }
            bottom.append(CGPoint(x: x, y: edge + thickness * bulge + 4 * sin(x / 31) * bulge + drip))
        }
        return top + bottom.reversed()
    }

    /// The snow to draw over the icon, on the 1024-point grid: a drift along the tile's top edge
    /// and a smaller one on the bottle's cap.
    public static func snowCaps() -> [[CGPoint]] {
        [
            mound(from: 180, to: 844, base: tileTop, height: 24, thickness: 34,
                  drips: [(318, 34, 17), (566, 26, 15), (742, 40, 18)]),
            mound(from: 406, to: 618, base: { _ in 166 }, height: 22, thickness: 20,
                  drips: [(468, 18, 12), (580, 12, 10)]),
        ]
    }
}
