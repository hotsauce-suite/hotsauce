import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import DictateCore

// docs/PLAN-screenshots.md R18: any picture opens in the editor as a capture would.

@Suite struct ScreenshotImportTests {
    func picture(width: Int, height: Int) throws -> Data {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let image = try #require(context.makeImage())
        return try #require(ScreenshotImage.png(image))
    }

    @Test func opensAPictureAtItsOwnSize() throws {
        let image = try ScreenshotImport.image(from: picture(width: 320, height: 200)).get()
        #expect(image.width == 320)
        #expect(image.height == 200)
        #expect(image.bitsPerComponent == 8)
    }

    @Test func refusesWhatIsntAPicture() {
        #expect(throws: ScreenshotImport.Failure.notAnImage) {
            try ScreenshotImport.image(from: Data("hello".utf8)).get()
        }
        #expect(throws: ScreenshotImport.Failure.notAnImage) {
            try ScreenshotImport.image(from: Data()).get()
        }
    }

    @Test func refusesAFileTooBigToOpen() throws {
        let data = try picture(width: 300, height: 40)
        #expect(throws: ScreenshotImport.Failure.tooLarge) {
            try ScreenshotImport.image(from: data, maxBytes: data.count - 1).get()
        }
    }

    @Test func scalesDownAPictureWithTooManyPixels() throws {
        let image = try ScreenshotImport.image(from: picture(width: 400, height: 200), maxPixels: 20_000).get()
        #expect(image.width == 200)
        #expect(image.height == 100)
        #expect(ScreenshotImport.fittedSide(width: 8064, height: 6048) == 8064)
        #expect(ScreenshotImport.fittedSide(width: 20_000, height: 10_000) == 11_313)
    }

    @Test func turnsAPhotoUprightAndMakesItPlainSRGB() throws {
        // A grey JPEG tagged "rotate 90°", as a phone held sideways writes it.
        let grey = try #require(CGContext(
            data: nil, width: 60, height: 20, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
        ))
        grey.setFillColor(gray: 0.5, alpha: 1)
        grey.fill(CGRect(x: 0, y: 0, width: 60, height: 20))
        let raw = try #require(grey.makeImage())
        let data = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil))
        CGImageDestinationAddImage(destination, raw, [kCGImagePropertyOrientation: 6] as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))
        let image = try ScreenshotImport.image(from: data as Data).get()
        #expect(image.width == 20)
        #expect(image.height == 60)
        #expect(image.bitsPerComponent == 8)
        #expect(image.colorSpace?.name == CGColorSpace.sRGB)
    }

    @Test func saysWhatWentWrong() {
        #expect(ScreenshotImport.message(.notAnImage).contains("isn’t a picture"))
        #expect(ScreenshotImport.message(.tooLarge).contains("too big"))
    }
}
