import CoreGraphics
import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-screenshots.md R16 (repeat the last area) and R17 (the 3-second timer).

@Suite struct LastCaptureAreaTests {
    let main = CaptureDisplay(id: 1, frame: CGRect(x: 0, y: 0, width: 1440, height: 900), pixelWidth: 2880, pixelHeight: 1800)
    let right = CaptureDisplay(id: 2, frame: CGRect(x: 1440, y: 0, width: 1920, height: 1080), pixelWidth: 1920, pixelHeight: 1080)

    func defaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "last-area-\(UUID())"))
    }

    @Test func nothingIsRememberedAtFirst() throws {
        #expect(LastCaptureArea.load(try defaults()) == nil)
    }

    @Test func aDraggedAreaIsRememberedAcrossLaunches() throws {
        let defaults = try defaults()
        LastCaptureArea.remember(CaptureSelection(kind: .area, rect: CGRect(x: 100, y: 120, width: 300, height: 200)), in: defaults)
        #expect(LastCaptureArea.load(defaults)?.rect == CGRect(x: 100, y: 120, width: 300, height: 200))
    }

    @Test func clickingAWindowOrTheDesktopKeepsTheLastArea() throws {
        let defaults = try defaults()
        LastCaptureArea.remember(CaptureSelection(kind: .area, rect: CGRect(x: 10, y: 10, width: 50, height: 50)), in: defaults)
        LastCaptureArea.remember(CaptureSelection(kind: .window(7), rect: CGRect(x: 0, y: 0, width: 800, height: 600)), in: defaults)
        LastCaptureArea.remember(CaptureSelection(kind: .display, rect: main.frame), in: defaults)
        #expect(LastCaptureArea.load(defaults)?.rect == CGRect(x: 10, y: 10, width: 50, height: 50))
    }

    @Test func aTinySlipKeepsTheLastArea() throws {
        let defaults = try defaults()
        LastCaptureArea.remember(CaptureSelection(kind: .area, rect: CGRect(x: 10, y: 10, width: 50, height: 50)), in: defaults)
        LastCaptureArea.remember(CaptureSelection(kind: .area, rect: CGRect(x: 300, y: 300, width: 2, height: 3)), in: defaults)
        LastCaptureArea.remember(CaptureSelection(kind: .area, rect: .zero), in: defaults)
        #expect(LastCaptureArea.load(defaults)?.rect == CGRect(x: 10, y: 10, width: 50, height: 50))
    }

    @Test func aDamagedOrTinyValueIsIgnored() throws {
        let defaults = try defaults()
        defaults.set(["a", "b"], forKey: LastCaptureArea.key)
        #expect(LastCaptureArea.load(defaults) == nil)
        defaults.set([1.0, 2.0, 3.0], forKey: LastCaptureArea.key)
        #expect(LastCaptureArea.load(defaults) == nil)
        defaults.set([1.0, 2.0, 1.0, 100.0], forKey: LastCaptureArea.key)
        #expect(LastCaptureArea.load(defaults) == nil)
        defaults.set([Double.nan, 2.0, 100.0, 100.0], forKey: LastCaptureArea.key)
        #expect(LastCaptureArea.load(defaults) == nil)
    }

    @Test func repeatsOnTheDisplayItWasOn() throws {
        let area = LastCaptureArea(rect: CGRect(x: 1500, y: 100, width: 400, height: 300))
        let picked = try #require(area.selection(on: [main, right]))
        #expect(picked.display == 1)
        #expect(picked.selection == CaptureSelection(kind: .area, rect: CGRect(x: 1500, y: 100, width: 400, height: 300)))
    }

    @Test func anAreaAcrossTwoDisplaysGoesToTheOneHoldingMore() throws {
        let area = LastCaptureArea(rect: CGRect(x: 1340, y: 100, width: 400, height: 100))
        let picked = try #require(area.selection(on: [main, right]))
        #expect(picked.display == 1)
        #expect(picked.selection.rect == CGRect(x: 1440, y: 100, width: 300, height: 100))
    }

    @Test func anAreaOnAnUnpluggedDisplayCantBeRepeated() {
        let area = LastCaptureArea(rect: CGRect(x: 1500, y: 100, width: 400, height: 300))
        #expect(area.selection(on: [main])?.selection == nil)
    }
}

@Suite struct ScreenshotTimerTests {
    @Test func countsDownFromThree() {
        #expect(ScreenshotTimer.seconds == 3)
        #expect(ScreenshotTimer.countdown == [3, 2, 1])
    }
}
