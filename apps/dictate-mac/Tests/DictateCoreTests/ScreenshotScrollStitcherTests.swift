import CoreGraphics
import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-screenshots.md R21: the joined picture is the page, pixel for pixel.

@Suite struct ScrollStitcherTests {
    let page = ScrollPage(width: 240, height: 900)
    let chrome = ScrollPage(width: 240, height: 900, seed: 42)

    func image(_ gray: [UInt8], width: Int = 240) throws -> CGImage {
        let height = gray.count / width
        var bytes = [UInt8](repeating: 255, count: gray.count * 4)
        for (i, value) in gray.enumerated() { for channel in 0..<3 { bytes[i * 4 + channel] = value } }
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        return try #require(context.makeImage())
    }

    /// The red channel, row by row from the top.
    func gray(_ image: CGImage) throws -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.flush()
        return stride(from: 0, to: bytes.count, by: 4).map { bytes[$0] }
    }

    @Test func framesJoinIntoThePageItself() throws {
        var stitcher = try #require(ScrollStitcher(first: try image(page.view(at: 0, rows: 240))))
        var offset = 0
        for distance in [97, 60, 131, 40, 5, 150] {
            offset += distance
            #expect(stitcher.add(try image(page.view(at: offset, rows: 240))) == .added)
        }
        #expect(stitcher.height == offset + 240)
        let joined = try #require(stitcher.image())
        #expect(joined.width == 240 && joined.height == offset + 240)
        #expect(try gray(joined) == page.view(at: 0, rows: offset + 240))
    }

    @Test func aFixedHeaderAndFooterAppearOnce() throws {
        // 30 rows of header and 24 of footer around a window onto the page.
        func frame(_ offset: Int) throws -> CGImage {
            try image(chrome.view(at: 0, rows: 30) + page.view(at: offset, rows: 186) + chrome.view(at: 500, rows: 24))
        }
        var stitcher = try #require(ScrollStitcher(first: try frame(0)))
        for offset in [71, 142, 213, 260] { #expect(stitcher.add(try frame(offset)) == .added) }
        let joined = try #require(stitcher.image())
        #expect(try gray(joined) == chrome.view(at: 0, rows: 30) + page.view(at: 0, rows: 260 + 186) + chrome.view(at: 500, rows: 24))
    }

    @Test func aFrameThatDoesntFitChangesNothing() throws {
        var stitcher = try #require(ScrollStitcher(first: try image(page.view(at: 0, rows: 240))))
        #expect(stitcher.add(try image(page.view(at: 0, rows: 240))) == .still)
        #expect(stitcher.add(try image(ScrollPage(width: 240, height: 900, seed: 5).view(at: 400, rows: 240))) == .lost)
        #expect(stitcher.add(try image(page.view(at: 40, rows: 200))) == .lost)
        #expect(try gray(try #require(stitcher.image())) == page.view(at: 0, rows: 240))
        // And it carries on from where it was.
        #expect(stitcher.add(try image(page.view(at: 80, rows: 240))) == .added)
        #expect(try gray(try #require(stitcher.image())) == page.view(at: 0, rows: 320))
    }

    @Test func aPageStillMovingIsUsedOnlyWhenItHasGoneFar() throws {
        var stitcher = try #require(ScrollStitcher(first: try image(page.view(at: 0, rows: 240))))
        #expect(stitcher.add(try image(page.view(at: 30, rows: 240)), steady: false) == .waiting)
        #expect(stitcher.height == 240)
        #expect(stitcher.add(try image(page.view(at: 100, rows: 240)), steady: false) == .added)
        #expect(stitcher.add(try image(page.view(at: 130, rows: 240)), steady: true) == .added)
        #expect(stitcher.height == 370)
    }

    @Test func stopsAtTheTallestPicture() throws {
        var stitcher = try #require(ScrollStitcher(first: try image(page.view(at: 0, rows: 240)), maxPixels: 240 * 400))
        #expect(stitcher.add(try image(page.view(at: 100, rows: 240))) == .added)
        #expect(stitcher.add(try image(page.view(at: 200, rows: 240))) == .full)
        #expect(stitcher.image()?.height == 340)
    }

    @Test func steadyMeansTwoFramesTheSame() throws {
        let one = ScrollStitcher.frame(try image(page.view(at: 10, rows: 240)))
        let moved = ScrollStitcher.frame(try image(page.view(at: 40, rows: 240)))
        #expect(ScrollStitcher.isSteady(one, one))
        #expect(!ScrollStitcher.isSteady(one, moved))
        #expect(!ScrollStitcher.isSteady(nil, one))
    }
}
