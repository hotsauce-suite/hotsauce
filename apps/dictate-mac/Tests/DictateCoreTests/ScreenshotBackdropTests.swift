import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import DictateCore

// docs/PLAN-screenshots.md R20: a backdrop is off by default, goes into the export, and never
// changes or uncovers the picture.

@Suite struct ScreenshotBackdropTests {
    func plain(_ width: Int, _ height: Int, _ color: ShotColor?) throws -> CGImage {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        if let color {
            context.setFillColor(color.cgColor)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try #require(context.makeImage())
    }

    /// Red, green, blue and alpha at a pixel, y down.
    func pixel(_ image: CGImage, _ x: Int, _ y: Int) throws -> [Int] {
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.flush()
        let i = (y * image.width + x) * 4
        return bytes[i..<i + 4].map { Int($0) }
    }

    @Test func isOffByDefaultAndCountsAsAnEdit() {
        var d = ShotDocument(sourceWidth: 400, sourceHeight: 200)
        #expect(d.backdrop == nil)
        #expect(d.framedRect == d.sourceBounds)
        #expect(!d.isEdited)
        d.backdrop = .ember
        #expect(d.isEdited)
        #expect(d.framedRect == CGRect(x: -28, y: -28, width: 456, height: 256))
        #expect(d.redactionsOnly.backdrop == nil)
    }

    @Test func survivesBeingStored() throws {
        var d = ShotDocument(sourceWidth: 40, sourceHeight: 20)
        d.backdrop = .ocean
        let back = try JSONDecoder().decode(ShotDocument.self, from: JSONEncoder().encode(d))
        #expect(back == d)
    }

    @Test func exportsThePictureUnchangedOnTheGradient() throws {
        let blue = ShotColor(hex: 0x1020F0)
        var d = ShotDocument(sourceWidth: 400, sourceHeight: 200)
        d.backdrop = .ember
        let out = try #require(ShotRenderer.export(d, source: try plain(400, 200, blue)))
        #expect(out.width == 456)
        #expect(out.height == 256)
        #expect(try pixel(out, 228, 128) == [0x10, 0x20, 0xF0, 255])
        // The top-left corner is the light end and the bottom-right the dark end; both opaque.
        let light = try pixel(out, 0, 0)
        let dark = try pixel(out, 455, 255)
        #expect(light[0] > dark[0])
        #expect(light[1] > dark[1])
        #expect(light[3] == 255)
        #expect(dark[3] == 255)
        // The picture's own corner is rounded away.
        #expect(try pixel(out, 28, 28)[2] < 0xC0)
    }

    @Test func framesTheCrop() throws {
        var d = ShotDocument(sourceWidth: 400, sourceHeight: 200)
        d.setCrop(CGRect(x: 100, y: 50, width: 100, height: 100))
        d.backdrop = .slate
        let out = try #require(ShotRenderer.export(d, source: try plain(400, 200, ShotColor(hex: 0xFFFFFF))))
        #expect(out.width == 148)
        #expect(out.height == 148)
        #expect(try pixel(out, 74, 74) == [255, 255, 255, 255])
    }

    @Test func aRedactionStillHidesOnABackdrop() throws {
        var d = ShotDocument(sourceWidth: 200, sourceHeight: 200)
        d.add(.redact(CGRect(x: 50, y: 50, width: 100, height: 100)), color: ShotPalette.redactColor, width: 6)
        d.backdrop = .paper
        let out = try #require(ShotRenderer.export(d, source: try plain(200, 200, ShotColor(hex: 0xFFFFFF))))
        #expect(try pixel(out, 124, 124) == [0x1D, 0x18, 0x15, 255])
    }

    @Test func nothingLeaksAtTheRoundedCorners() throws {
        // Whatever is under a redaction or a pixelation, corners included, the export is the same.
        let area = CGRect(x: 0, y: 0, width: 200, height: 200)
        for shape in [ShotShape.redact(area), .pixelate(area)] {
            var d = ShotDocument(sourceWidth: 200, sourceHeight: 200)
            d.add(shape, color: ShotPalette.redactColor, width: 6)
            d.backdrop = .ocean
            let white = try #require(ShotRenderer.exportPNG(d, source: try plain(200, 200, ShotColor(hex: 0xFFFFFF))))
            let red = try #require(ShotRenderer.exportPNG(d, source: try plain(200, 200, ShotColor(hex: 0xFF0000))))
            #expect(white == red)
        }
    }

    @Test func theEditorsKeptBackdropIsSmallAndMatches() throws {
        let picture = CGRect(x: 0, y: 0, width: 4000, height: 2000)
        let kept = try #require(ShotRenderer.backdropImage(.ember, around: picture))
        #expect(kept.width == 1600)
        #expect(kept.height == 898)
        let light = try pixel(kept, 0, 0)
        let dark = try pixel(kept, 1599, 897)
        #expect(light[1] > dark[1])
    }

    @Test func aSeeThroughPictureShowsTheGradientEvenUnderASpotlight() throws {
        var d = ShotDocument(sourceWidth: 200, sourceHeight: 200)
        d.backdrop = .paper
        let empty = try plain(200, 200, nil)
        let without = try pixel(try #require(ShotRenderer.export(d, source: empty)), 60, 60)
        d.add(.spotlight(CGRect(x: 120, y: 120, width: 40, height: 40)), color: ShotPalette.defaultColor, width: 6)
        let with = try pixel(try #require(ShotRenderer.export(d, source: empty)), 60, 60)
        #expect(without == with)
        #expect(without[0] > 0xD0)
    }

    @Test func aDragFromTheRoomStartsAtThePicturesEdge() {
        let picture = CGRect(x: 10, y: 20, width: 100, height: 50)
        #expect(ShotGeometry.nearest(CGPoint(x: -5, y: 40), in: picture) == CGPoint(x: 10, y: 40))
        #expect(ShotGeometry.nearest(CGPoint(x: 200, y: 90), in: picture) == CGPoint(x: 110, y: 70))
        #expect(ShotGeometry.nearest(CGPoint(x: 50, y: 50), in: picture) == CGPoint(x: 50, y: 50))
    }

    @Test func sizesFollowThePicture() {
        #expect(ShotBackdrop.padding(for: CGSize(width: 10, height: 10)) == 24)
        #expect(ShotBackdrop.padding(for: CGSize(width: 20_000, height: 10)) == 400)
        #expect(ShotBackdrop.cornerRadius(for: CGSize(width: 300, height: 4)) == 1)
        #expect(ShotBackdrop.cornerRadius(for: CGSize(width: 4000, height: 3000)) == 32)
        #expect(Set(ShotBackdrop.allCases.map(\.name)).count == ShotBackdrop.allCases.count)
    }

    @Test func aTinyPictureExports() throws {
        for backdrop in ShotBackdrop.allCases {
            var d = ShotDocument(sourceWidth: 1, sourceHeight: 1)
            d.backdrop = backdrop
            let out = try #require(ShotRenderer.export(d, source: try plain(1, 1, ShotColor(hex: 0xFFFFFF))))
            #expect(out.width == 49)
        }
    }
}
