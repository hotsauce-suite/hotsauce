import CoreGraphics
import Foundation

/// A gradient behind the picture, with room around it, rounded corners and a shadow
/// (docs/PLAN-screenshots.md R20). Off unless picked; the sizes follow the picture's.
public enum ShotBackdrop: String, CaseIterable, Codable, Sendable {
    case ember, dawn, ocean, forest, slate, paper

    public var name: String {
        switch self {
        case .ember: "Ember"
        case .dawn: "Dawn"
        case .ocean: "Ocean"
        case .forest: "Forest"
        case .slate: "Slate"
        case .paper: "Paper"
        }
    }

    /// The gradient's top-left and bottom-right colours.
    public var colors: (from: ShotColor, to: ShotColor) {
        switch self {
        case .ember: (ShotColor(hex: 0xFFA25C), ShotColor(hex: 0xC93A1E))
        case .dawn: (ShotColor(hex: 0xFFD9B8), ShotColor(hex: 0xE58FA6))
        case .ocean: (ShotColor(hex: 0x6FC3DF), ShotColor(hex: 0x23508E))
        case .forest: (ShotColor(hex: 0xA9CF8E), ShotColor(hex: 0x2C6B57))
        case .slate: (ShotColor(hex: 0x5B626E), ShotColor(hex: 0x22262D))
        case .paper: (ShotColor(hex: 0xF7F2EA), ShotColor(hex: 0xE3DACB))
        }
    }

    /// The room on every side, in whole source pixels.
    public static func padding(for size: CGSize) -> CGFloat {
        min(400, max(24, (max(size.width, size.height) * 0.07).rounded()))
    }

    /// The picture's corner radius; never more than a quarter of its shorter side.
    public static func cornerRadius(for size: CGSize) -> CGFloat {
        let shorter = min(size.width, size.height)
        return min(shorter / 4, min(32, max(8, shorter * 0.02)))
    }

    /// The picture with its room around it.
    public static func frame(around picture: CGRect) -> CGRect {
        let room = padding(for: picture.size)
        return picture.insetBy(dx: -room, dy: -room)
    }
}

extension ShotRenderer {
    /// The document as it is exported: on its backdrop when it has one. The context is in source
    /// pixels, as for `draw`. The editor passes `behind`, the gradient and shadow drawn once by
    /// `backdropImage`, so a drag doesn't blur a big shadow on every move.
    public static func drawFramed(_ document: ShotDocument, source: CGImage, in context: CGContext, skipping: Set<Int> = [], behind: CGImage? = nil) {
        guard let backdrop = document.backdrop else {
            draw(document, source: source, in: context, skipping: skipping)
            return
        }
        let picture = document.visibleRect
        let frame = document.framedRect
        context.saveGState()
        context.clip(to: frame)
        if let behind {
            context.saveGState()
            context.interpolationQuality = .high
            // CGImage draws bottom-up; flip it locally.
            context.translateBy(x: frame.minX, y: frame.maxY)
            context.scaleBy(x: 1, y: -1)
            context.draw(behind, in: CGRect(origin: .zero, size: frame.size))
            context.restoreGState()
        } else {
            drawBackdrop(backdrop, around: picture, in: context, shadowScale: 1)
        }

        // The picture in its own layer, so a spotlight dims it and not the gradient. The corners
        // are cut from the finished layer, not by a rounded clip while drawing: a soft clip edge
        // could let a little of the original through a redaction that covers a corner.
        context.saveGState()
        context.clip(to: picture)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        draw(document, source: source, in: context, skipping: skipping)
        context.setBlendMode(.clear)
        context.addRect(picture)
        context.addPath(roundedPath(picture))
        context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
        context.fillPath(using: .evenOdd)
        context.endTransparencyLayer()
        context.restoreGState()
        context.restoreGState()
    }

    /// The gradient and shadow around `picture`, small enough to keep: it is all soft, so it
    /// scales up cleanly.
    public static func backdropImage(_ backdrop: ShotBackdrop, around picture: CGRect, maxSide: CGFloat = 1600) -> CGImage? {
        let frame = ShotBackdrop.frame(around: picture)
        let scale = min(1, maxSide / max(frame.width, frame.height))
        let width = max(1, Int((frame.width * scale).rounded()))
        let height = max(1, Int((frame.height * scale).rounded()))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                  space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else { return nil }
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(width) / frame.width, y: -CGFloat(height) / frame.height)
        context.translateBy(x: -frame.minX, y: -frame.minY)
        drawBackdrop(backdrop, around: picture, in: context, shadowScale: scale)
        return context.makeImage()
    }

    private static func roundedPath(_ picture: CGRect) -> CGPath {
        let radius = ShotBackdrop.cornerRadius(for: picture.size)
        return CGPath(roundedRect: picture, cornerWidth: radius, cornerHeight: radius, transform: nil)
    }

    /// Shadows ignore the context's scale, so `shadowScale` carries it.
    private static func drawBackdrop(_ backdrop: ShotBackdrop, around picture: CGRect, in context: CGContext, shadowScale: CGFloat) {
        let frame = ShotBackdrop.frame(around: picture)
        let room = ShotBackdrop.padding(for: picture.size)
        drawGradient(backdrop, over: frame, in: context)

        // The shape that casts the shadow sits a little low inside the picture, instead of using a
        // shadow offset, whose direction differs between flipped and unflipped contexts.
        let drop = min(room * 0.12, min(picture.width, picture.height) / 4)
        let caster = CGRect(x: picture.minX + drop, y: picture.minY + drop * 1.5, width: picture.width - drop * 2, height: picture.height - drop * 2)
        // The shadow stops just inside the picture's edge, so see-through pictures show the
        // gradient, no seam shows at the edge, and the caster itself is never seen.
        let inset = drop * 0.4
        let inner = picture.insetBy(dx: inset, dy: inset)
        context.saveGState()
        context.addRect(frame)
        context.addPath(roundedPath(inner))
        context.clip(using: .evenOdd)
        context.setShadow(offset: .zero, blur: room * 0.7 * shadowScale, color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.55))
        context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
        context.addPath(roundedPath(caster))
        context.fillPath()
        context.restoreGState()
    }

    /// Corner to corner over `rect`.
    public static func drawGradient(_ backdrop: ShotBackdrop, over rect: CGRect, in context: CGContext) {
        let ends = backdrop.colors
        let colors = [ends.from.cgColor, ends.to.cgColor] as CFArray
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let gradient = CGGradient(colorsSpace: space, colors: colors, locations: [0, 1])
        else { return }
        context.saveGState()
        context.clip(to: rect)
        context.drawLinearGradient(
            gradient, start: CGPoint(x: rect.minX, y: rect.minY), end: CGPoint(x: rect.maxX, y: rect.maxY),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
        context.restoreGState()
    }
}
