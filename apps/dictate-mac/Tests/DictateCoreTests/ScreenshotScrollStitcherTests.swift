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
        let context = try canvas(width, height)
        let bytes = try #require(context.data).assumingMemoryBound(to: UInt8.self)
        for (i, value) in gray.enumerated() {
            for channel in 0..<3 { bytes[i * 4 + channel] = value }
            bytes[i * 4 + 3] = 255
        }
        return try #require(context.makeImage())
    }

    /// The red channel, row by row from the top.
    func gray(_ image: CGImage) throws -> [UInt8] {
        let context = try canvas(image.width, image.height)
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.flush()
        let bytes = try #require(context.data).assumingMemoryBound(to: UInt8.self)
        return (0..<(image.width * image.height)).map { bytes[$0 * 4] }
    }

    private func canvas(_ width: Int, _ height: Int) throws -> CGContext {
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        return try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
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

    @Test func aFooterWhoseNumberChangesAppearsOnce() throws {
        func frame(_ offset: Int, _ digit: Int) -> [UInt8] {
            var gray = page.view(at: offset, rows: 210) + chrome.view(at: 500, rows: 30)
            for y in 226..<234 { for x in 200..<216 { gray[y * 240 + x] = UInt8(digit * 60) } }
            return gray
        }
        var stitcher = try #require(ScrollStitcher(first: try image(frame(0, 0))))
        for (digit, offset) in [(1, 71), (2, 142), (3, 213)] { #expect(stitcher.add(try image(frame(offset, digit))) == .added) }
        #expect(try gray(try #require(stitcher.image())) == page.view(at: 0, rows: 213) + frame(213, 3))
    }

    @Test func aLinksAddressInTheCornerStaysOutOfTheMiddle() throws {
        // What a browser shows at the bottom left while the pointer is on a link: a new one each time.
        func frame(_ offset: Int, link: Int) -> [UInt8] {
            var gray = page.view(at: offset, rows: 240)
            for y in 222..<240 { for x in 0..<80 { gray[y * 240 + x] = UInt8(link) } }
            return gray
        }
        var stitcher = try #require(ScrollStitcher(first: try image(page.view(at: 0, rows: 240))))
        for (link, offset) in [(200, 71), (150, 142), (100, 213)] { #expect(stitcher.add(try image(frame(offset, link: link))) == .added) }
        #expect(try gray(try #require(stitcher.image())) == page.view(at: 0, rows: 213) + frame(213, link: 100))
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
