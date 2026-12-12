import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-app-icon.md I6: the Dock icon follows the look the page picked, and keeps it.

@Suite struct AppIconBridgeTests {
    @Test func readsKnownLooksOnly() {
        #expect(AppIconBridge.parse(["icon": "spruce"] as [String: Any]) == .spruce)
        #expect(AppIconBridge.parse(["icon": "winter"] as [String: Any]) == .winter)
        #expect(AppIconBridge.parse(["icon": "seasonal"] as [String: Any]) == nil)
        #expect(AppIconBridge.parse(["icon": 3] as [String: Any]) == nil)
        #expect(AppIconBridge.parse("dark") == nil)
        #expect(AppIconBridge.parse(nil) == nil)
    }

    @Test func everyLookTheWebDrawsHasAPalette() {
        #expect(AppIconBridge.Look.allCases.map(\.rawValue) == ["standard", "warm", "dark", "spruce", "plain", "autumn", "winter"])
        #expect(AppIconBridge.Look.winter.palette.snow)
        #expect(!AppIconBridge.Look.dark.palette.snow)
        #expect(AppIconBridge.Look.standard.palette == AppIconBridge.Look.dark.palette)
        #expect(AppIconBridge.Look.spruce.palette.ring != nil)
    }

    @Test func keepsThePickAcrossLaunches() throws {
        let defaults = try #require(UserDefaults(suiteName: "AppIconBridgeTests-\(UUID().uuidString)"))
        #expect(AppIconBridge.saved(defaults) == .standard)
        AppIconBridge.save(.autumn, defaults)
        #expect(AppIconBridge.saved(defaults) == .autumn)
        AppIconBridge.save(.standard, defaults)
        #expect(defaults.string(forKey: AppIconBridge.defaultsKey) == nil)
        defaults.set("flame", forKey: AppIconBridge.defaultsKey)
        #expect(AppIconBridge.saved(defaults) == .standard)
    }
}
