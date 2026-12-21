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

    /// Bigger files or pictures are refused before decoding, so a stray huge file can't stall the app.
    public static let maxBytes = 200 * 1024 * 1024
    public static let maxSide = 16_384

    public static func image(from data: Data, maxSide: Int = maxSide, maxBytes: Int = maxBytes) -> Result<CGImage, Failure> {
        guard data.count <= maxBytes else { return .failure(.tooLarge) }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              width > 0, height > 0
        else { return .failure(.notAnImage) }
        guard width <= maxSide, height <= maxSide else { return .failure(.tooLarge) }
        // A full-size "thumbnail" with the transform is ImageIO's way to apply the orientation.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(width, height),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let upright = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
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
