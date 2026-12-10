import CoreGraphics
import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-seasonal-touches.md S9: a snow cap on the Dock icon in winter.

@Suite struct SeasonBridgeTests {
    @Test func readsWinterOnly() {
        #expect(SeasonBridge.parse(["winter": true] as [String: Any]) == true)
        #expect(SeasonBridge.parse(["winter": false] as [String: Any]) == false)
        #expect(SeasonBridge.parse(["winter": "yes"] as [String: Any]) == nil)
        #expect(SeasonBridge.parse("winter") == nil)
        #expect(SeasonBridge.parse(nil) == nil)
    }

    @Test func followsTheTilesRoundedCorners() {
        #expect(SeasonBridge.tileTop(512) == 100)
        #expect(SeasonBridge.tileTop(100) == 285)
        #expect(SeasonBridge.tileTop(200) > 100)
        #expect(abs(SeasonBridge.tileTop(200) - SeasonBridge.tileTop(824)) < 0.001)
    }

    @Test func snowSitsOnTheTopOfTheIconAndStaysOnTheGrid() {
        let caps = SeasonBridge.snowCaps()
        #expect(caps.count == 2)
        for shape in caps {
            #expect(shape.count > 20)
            for p in shape {
                #expect((0...1024).contains(p.x))
                #expect((0...1024).contains(p.y))
            }
        }
        // The drift covers the tile's top edge and stays in the top fifth of the icon.
        let drift = caps[0]
        let middle = drift.filter { abs($0.x - 512) < 4 }
        #expect(middle.contains { $0.y < 100 })
        #expect(middle.contains { $0.y > 100 })
        #expect(drift.allSatisfy { $0.y < 220 })
    }
}
