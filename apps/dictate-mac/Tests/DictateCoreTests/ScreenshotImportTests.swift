import CoreGraphics
import Foundation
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

    @Test func refusesAPictureTooBigToEdit() throws {
        let data = try picture(width: 300, height: 40)
        #expect(throws: ScreenshotImport.Failure.tooLarge) {
            try ScreenshotImport.image(from: data, maxSide: 299).get()
        }
        #expect(throws: ScreenshotImport.Failure.tooLarge) {
            try ScreenshotImport.image(from: data, maxBytes: data.count - 1).get()
        }
    }

    @Test func saysWhatWentWrong() {
        #expect(ScreenshotImport.message(.notAnImage).contains("isn’t a picture"))
        #expect(ScreenshotImport.message(.tooLarge).contains("too big"))
    }
}
