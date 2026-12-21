import CoreGraphics
import Foundation
import ImageIO

// Open or paste any image into the screenshot editor (docs/PLAN-screenshots.md R18). The picture
// is decoded once, turned upright (a phone photo's orientation applied) and redrawn as plain sRGB,
// so the editor and the exporter see it exactly as they see a capture.
public enum ScreenshotImport {
    public enum Failure: Error, Equatable, Sendable {
        case notAnImage
        case tooLarge
    }

    /// Bigger files are refused before decoding, so a stray huge file can't stall the app.
    public static let maxBytes = 200 * 1024 * 1024
    /// Pictures with more pixels than this (64 MP, about a 48 MP phone photo plus room) are
    /// scaled down to fit, so one import can't take gigabytes of memory.
    public static let maxPixels = 64_000_000

    /// The longest side, in pixels, a picture of this size opens at.
    public static func fittedSide(width: Int, height: Int, maxPixels: Int = Self.maxPixels) -> Int {
        let longest = max(width, height)
        let pixels = Double(width) * Double(height)
        guard pixels > Double(maxPixels) else { return longest }
        return max(1, Int((Double(longest) * (Double(maxPixels) / pixels).squareRoot()).rounded(.down)))
    }

    public static func image(from data: Data, maxPixels: Int = Self.maxPixels, maxBytes: Int = Self.maxBytes) -> Result<CGImage, Failure> {
        guard data.count <= maxBytes else { return .failure(.tooLarge) }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            return .failure(.notAnImage)
        }
        // HEIC and friends can hold several pictures; the primary one is what Photos shows.
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              width > 0, height > 0
        else { return .failure(.notAnImage) }
        // A "thumbnail" with the transform is ImageIO's way to apply the orientation; its size
        // caps the pixels.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: fittedSide(width: width, height: height, maxPixels: maxPixels),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let upright = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary),
              let plain = redraw(upright)
        else { return .failure(.notAnImage) }
        return .success(plain)
    }

    /// 8-bit sRGB with alpha, as captures are.
    static func redraw(_ image: CGImage) -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                  space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return context.makeImage()
    }

    public static func message(_ failure: Failure) -> String {
        switch failure {
        case .notAnImage: "That isn’t a picture the editor can open"
        case .tooLarge: "That picture is too big to edit"
        }
    }
}
