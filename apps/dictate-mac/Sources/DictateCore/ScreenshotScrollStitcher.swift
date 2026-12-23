import CoreGraphics
import Foundation

/// Joins the frames of a scrolling area into one tall picture (docs/PLAN-screenshots.md R21). Each
/// frame adds only the rows that are new, from a little above anything fixed at the bottom; the
/// bottom goes in once, at the end, and a fixed header appears once, at the top.
public struct ScrollStitcher {
    private struct Strip {
        /// The bottom `rows + below` rows of its frame.
        var image: CGImage
        var rows: Int
        /// What is fixed at the bottom, and some more when there is room: a browser shows a link's
        /// address in the bottom corner, and a footer can look shorter in one frame than another.
        var below: Int
    }

    public let width: Int
    public let frameHeight: Int
    /// The picture's height so far, in pixels.
    public private(set) var height: Int
    private let maxHeight: Int
    private let first: CGImage
    private var last: ScrollFrame
    private var strips: [Strip] = []

    public init?(first image: CGImage, maxPixels: Int = ScreenshotImport.maxPixels) {
        guard let frame = Self.frame(image), let copy = Self.copy(image, top: 0, rows: image.height) else { return nil }
        width = image.width
        frameHeight = image.height
        height = image.height
        maxHeight = max(image.height, maxPixels / max(1, image.width))
        first = copy
        last = frame
    }

    /// Adds what a new frame shows below the last one used. `steady` says the page has stopped
    /// moving; while it is still moving only a big step is used, so a bounce at the end of the
    /// page never gets in.
    public mutating func add(_ image: CGImage, expected: Int? = nil, steady: Bool = true) -> ScrollDriver.Outcome {
        guard image.width == width, image.height == frameHeight, let frame = Self.frame(image) else { return .lost }
        switch ScrollMatcher.match(last, frame, expected: expected) {
        case .still: return .still
        case .lost: return .lost
        case let .moved(rows, fixed):
            if !steady, rows < frameHeight / 3 { return .waiting }
            guard height + rows <= maxHeight else { return .full }
            // Not so much more that a fixed header at the top gets in.
            let below = fixed + min(frameHeight / 10, max(0, frameHeight * 7 / 10 - rows - fixed))
            guard let strip = Self.copy(image, top: frameHeight - rows - below, rows: rows + below) else { return .lost }
            strips.append(Strip(image: strip, rows: rows, below: below))
            height += rows
            last = frame
            return .added
        }
    }

    /// The tall picture. The bottom of the frames, with any footer, comes from the last one.
    public func image() -> CGImage? {
        guard let lastStrip = strips.last, let footer = strips.map(\.below).min() else { return first }
        guard let context = Self.context(width: width, height: height, like: first) else { return nil }
        var top = 0
        func place(_ image: CGImage, from: Int, rows: Int) {
            guard rows > 0, let part = image.cropping(to: CGRect(x: 0, y: from, width: width, height: rows)) else { return }
            context.draw(part, in: CGRect(x: 0, y: height - top - rows, width: width, height: rows))
            top += rows
        }
        place(first, from: 0, rows: frameHeight - footer)
        for strip in strips { place(strip.image, from: strip.below - footer, rows: strip.rows) }
        place(lastStrip.image, from: lastStrip.image.height - footer, rows: footer)
        return context.makeImage()
    }

    /// The same picture twice in a row: the page has stopped moving.
    public static func isSteady(_ one: ScrollFrame?, _ other: ScrollFrame?) -> Bool {
        guard let one, let other else { return false }
        return ScrollMatcher.match(one, other) == .still
    }

    public static func frame(_ image: CGImage) -> ScrollFrame? {
        let width = image.width, height = image.height
        guard width > 0, height > 0 else { return nil }
        var gray = [UInt8](repeating: 0, count: width * height)
        let drawn = gray.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(
                data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.interpolationQuality = .none
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? ScrollFrame(gray: gray, width: width, height: height) : nil
    }

    /// Its own copy of some rows, so a whole display's frame isn't kept in memory for a strip.
    private static func copy(_ image: CGImage, top: Int, rows: Int) -> CGImage? {
        guard let part = image.cropping(to: CGRect(x: 0, y: top, width: image.width, height: rows)),
              let context = context(width: part.width, height: part.height, like: image)
        else { return nil }
        context.draw(part, in: CGRect(x: 0, y: 0, width: part.width, height: part.height))
        return context.makeImage()
    }

    private static func context(width: Int, height: Int, like image: CGImage) -> CGContext? {
        func make(_ space: CGColorSpace?) -> CGContext? {
            guard let space, space.model == .rgb else { return nil }
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )
            context?.interpolationQuality = .none
            return context
        }
        return make(image.colorSpace) ?? make(CGColorSpace(name: CGColorSpace.sRGB))
    }
}
