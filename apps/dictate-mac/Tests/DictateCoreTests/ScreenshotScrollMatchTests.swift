import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-screenshots.md R21: lining up two frames of a scrolling page, on made-up pages.

/// A made-up page: lines of "words" in random greys, with gaps, on white.
struct ScrollPage {
    let width: Int
    let height: Int
    var pixels: [UInt8]

    init(width: Int = 240, height: Int = 900, seed: UInt64 = 7) {
        self.width = width
        self.height = height
        pixels = [UInt8](repeating: 250, count: width * height)
        var state = seed
        func random(_ below: Int) -> Int {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((state >> 33) % UInt64(below))
        }
        var y = 6
        while y + 8 < height {
            var x = 8 + random(30)
            while x < width - 20 {
                let length = 10 + random(40)
                let shade = UInt8(20 + random(120))
                let top = y + random(3)
                for row in top..<min(height, top + 5) {
                    for column in x..<min(width - 8, x + length) { pixels[row * width + column] = shade }
                }
                x += length + 6 + random(14)
            }
            y += 14 + random(8)
        }
    }

    /// What a window of `rows` rows shows at this offset; past the end is white.
    func view(at offset: Int, rows: Int) -> [UInt8] {
        var out = [UInt8](repeating: 250, count: width * rows)
        for y in 0..<rows where offset + y < height {
            for x in 0..<width { out[y * width + x] = pixels[(offset + y) * width + x] }
        }
        return out
    }

    func frame(at offset: Int, rows: Int = 240, _ change: (inout [UInt8]) -> Void = { _ in }) -> ScrollFrame {
        var gray = view(at: offset, rows: rows)
        change(&gray)
        return ScrollFrame(gray: gray, width: width, height: rows)!
    }
}

@Suite struct ScrollMatcherTests {
    let page = ScrollPage()

    /// Paints rows, or part of them, over a frame: a header, a footer, a sidebar.
    func paint(_ gray: inout [UInt8], rows: Range<Int>, columns: Range<Int>? = nil, from other: ScrollPage) {
        for y in rows {
            for x in columns ?? 0..<page.width { gray[y * page.width + x] = other.pixels[y * page.width + x] }
        }
    }

    @Test func findsTheExactDistance() {
        for distance in [1, 2, 7, 40, 96, 150, 190] {
            guard case let .moved(rows, _) = ScrollMatcher.match(page.frame(at: 100), page.frame(at: 100 + distance)) else {
                Issue.record("no match for \(distance)")
                continue
            }
            #expect(rows == distance)
        }
    }

    @Test func aPageThatDidntMoveIsStill() {
        #expect(ScrollMatcher.match(page.frame(at: 50), page.frame(at: 50)) == .still)
        // A cursor blinking.
        let blink = page.frame(at: 50) { gray in
            for y in 100..<112 { gray[y * page.width + 60] = 0 }
        }
        #expect(ScrollMatcher.match(page.frame(at: 50), blink) == .still)
    }

    @Test func aSmallAnimationOnAPageThatDidntMoveIsStill() {
        let other = ScrollPage(seed: 99)
        let animated = page.frame(at: 50) { paint(&$0, rows: 80..<140, columns: 40..<120, from: other) }
        #expect(ScrollMatcher.match(page.frame(at: 50), animated) == .still)
    }

    @Test func anotherPageIsLostNotStitched() {
        #expect(ScrollMatcher.match(page.frame(at: 100), ScrollPage(seed: 1234).frame(at: 300)) == .lost)
        let blank = ScrollFrame(rows: 240, columns: 30, cells: [UInt8](repeating: 250, count: 7200))!
        #expect(ScrollMatcher.match(page.frame(at: 100), blank) == .lost)
    }

    @Test func scrollingBackUpIsLost() {
        for seed in 1...6 {
            let page = ScrollPage(seed: UInt64(seed))
            for distance in [15, 60, 80, 130] {
                #expect(ScrollMatcher.match(page.frame(at: 300), page.frame(at: 300 - distance)) == .lost)
            }
        }
    }

    @Test func aHeaderASidebarAndAFooterDontMoveTheAnswer() {
        let chrome = ScrollPage(seed: 42)
        func frame(_ offset: Int) -> ScrollFrame {
            page.frame(at: offset) { gray in
                paint(&gray, rows: 0..<240, columns: 0..<80, from: chrome)
                paint(&gray, rows: 0..<40, from: chrome)
                paint(&gray, rows: 210..<240, from: chrome)
            }
        }
        guard case let .moved(rows, fixed) = ScrollMatcher.match(frame(100), frame(180)) else {
            Issue.record("no match")
            return
        }
        #expect(rows == 80)
        #expect(fixed == 30)
    }

    @Test func aFooterWhoseNumberChangesIsStillAFooter() {
        let chrome = ScrollPage(seed: 42)
        for (number, distance) in [(1, 37), (2, 80), (3, 120)] {
            func frame(_ offset: Int, _ digit: Int) -> ScrollFrame {
                page.frame(at: offset) { gray in
                    paint(&gray, rows: 0..<240, columns: 0..<80, from: chrome)
                    paint(&gray, rows: 210..<240, from: chrome)
                    for y in 228..<236 { for x in 200..<216 { gray[y * page.width + x] = UInt8(digit * 60) } }
                }
            }
            #expect(ScrollMatcher.match(frame(100, 0), frame(100 + distance, number)) == .moved(rows: distance, fixedBottom: 30))
        }
    }

    @Test func aRepeatingPatternTakesTheExpectedDistance() {
        // The same bar every 20 rows, with nothing to tell them apart.
        func frame(_ offset: Int) -> ScrollFrame {
            var gray = [UInt8](repeating: 250, count: 240 * 240)
            for y in 0..<240 where (y + offset) % 20 < 6 { for x in 20..<200 { gray[y * 240 + x] = 60 } }
            return ScrollFrame(gray: gray, width: 240, height: 240)!
        }
        #expect(ScrollMatcher.match(frame(0), frame(90), expected: 90) == .moved(rows: 90, fixedBottom: 0))
        guard case let .moved(rows, _) = ScrollMatcher.match(frame(0), frame(90)) else {
            Issue.record("no match")
            return
        }
        #expect(rows == 10)
    }

    @Test func aTableOfNearlyIdenticalRowsIsToldApartByItsDetails() {
        // Every row is the same but for one small mark, and rows ten apart differ even less.
        func frame(_ offset: Int) -> ScrollFrame {
            var gray = [UInt8](repeating: 250, count: 240 * 240)
            for y in 0..<240 {
                let line = (y + offset) / 20, inside = (y + offset) % 20
                guard inside >= 4, inside < 14 else { continue }
                for x in 16..<120 where x % 24 < 16 { gray[y * 240 + x] = 60 }
                if inside < 8 + line / 10 { for x in 160..<168 { gray[y * 240 + x] = 60 } }
                if inside < 5 + line % 10 { for x in 184..<192 { gray[y * 240 + x] = 60 } }
            }
            return ScrollFrame(gray: gray, width: 240, height: 240)!
        }
        for start in [0, 35, 100] {
            for distance in [31, 67, 90, 131] {
                for expected in [nil, 90] {
                    guard case let .moved(rows, _) = ScrollMatcher.match(frame(start), frame(start + distance), expected: expected) else {
                        Issue.record("no match for \(distance)")
                        continue
                    }
                    #expect(rows == distance)
                }
            }
        }
    }

    @Test func aFloatingButtonDoesntConfuseThem() {
        func frame(_ offset: Int) -> ScrollFrame {
            var gray = [UInt8](repeating: 250, count: 240 * 240)
            for y in 0..<240 {
                let line = (y + offset) / 20, inside = (y + offset) % 20
                if inside >= 4, inside < 14 {
                    for x in 16..<120 where x % 24 < 16 { gray[y * 240 + x] = 60 }
                    if inside < 5 + line % 10 { for x in 184..<192 { gray[y * 240 + x] = 60 } }
                }
                if y >= 170, y < 210 { for x in 40..<100 { gray[y * 240 + x] = 130 } }
            }
            return ScrollFrame(gray: gray, width: 240, height: 240)!
        }
        for expected in [nil, 90] {
            guard case let .moved(rows, _) = ScrollMatcher.match(frame(30), frame(120), expected: expected) else {
                Issue.record("no match")
                continue
            }
            #expect(rows == 90)
        }
    }

    @Test func framesOfDifferentSizesNeverMatch() {
        #expect(ScrollMatcher.match(page.frame(at: 0, rows: 240), page.frame(at: 0, rows: 200)) == .lost)
        #expect(ScrollFrame(rows: 2, columns: 2, cells: [1, 2, 3]) == nil)
        #expect(ScrollFrame(gray: [1, 2, 3], width: 2, height: 2) == nil)
    }
}

@Suite struct ScrollDriverTests {
    func run(_ canScroll: Bool, _ outcomes: [ScrollDriver.Outcome]) -> ScrollDriver.Step {
        var driver = ScrollDriver(canScroll: canScroll)
        for outcome in outcomes { driver.after(outcome) }
        return driver.next
    }

    @Test func scrollsUntilThePageStopsMoving() {
        #expect(run(true, []) == .scroll)
        #expect(run(true, [.added, .added]) == .scroll)
        // Looks again before scrolling again: the page may only be slow.
        #expect(run(true, [.added, .still]) == .lookAgain)
        #expect(run(true, [.added, .still, .added]) == .scroll)
        #expect(run(true, [.added, .still, .still]) == .scroll)
        #expect(run(true, [.added, .still, .still, .still]) == .lookAgain)
        #expect(run(true, [.added, .still, .still, .still, .still]) == .finish(.end))
    }

    @Test func saysWhenThePersonScrolledTooFar() {
        func lost(_ outcomes: [ScrollDriver.Outcome]) -> Bool {
            var driver = ScrollDriver(canScroll: false)
            for outcome in outcomes { driver.after(outcome) }
            return driver.hasLostPlace
        }
        #expect(!lost([.added, .lost, .lost]))
        #expect(lost([.added, .lost, .lost, .lost]))
        #expect(!lost([.added, .lost, .lost, .lost, .still]))
        #expect(!lost([.added, .lost, .lost, .lost, .added]))
    }

    @Test func handsOverWhenThePageDoesntAnswer() {
        #expect(run(true, [.still, .still, .still, .still]) == .watch)
        #expect(run(true, [.lost, .lost, .lost, .lost]) == .watch)
        #expect(run(true, [.still, .still, .still, .still, .added, .still, .still, .still, .still]) == .watch)
    }

    @Test func looksAgainBeforeGivingUp() {
        #expect(run(true, [.added, .lost]) == .lookAgain)
        #expect(run(true, [.added, .lost, .added]) == .scroll)
        #expect(run(true, [.added, .lost, .lost, .lost, .lost]) == .finish(.lostPlace))
    }

    @Test func withoutPermissionThePersonScrolls() {
        #expect(run(false, []) == .watch)
        #expect(run(false, [.added, .still, .still, .still, .lost, .waiting]) == .watch)
    }

    @Test func stopsAtTheTallestPicture() {
        #expect(run(true, [.added, .full]) == .finish(.full))
        #expect(run(false, [.full]) == .finish(.full))
        #expect(ScrollDriver.Reason.end.note == nil)
        #expect(ScrollDriver.Reason.full.note != nil && ScrollDriver.Reason.lostPlace.note != nil)
    }

    @Test func stepsAPrimeDistanceUnderHalfTheArea() {
        #expect(ScrollDriver.step(areaHeight: 500) == 199)
        #expect(ScrollDriver.step(areaHeight: 100) == 37)
        #expect(ScrollDriver.step(areaHeight: 10) == 19)
        #expect(ScrollDriver.step(areaHeight: 5000) == 599)
    }
}
