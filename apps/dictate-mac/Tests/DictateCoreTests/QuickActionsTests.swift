@testable import DictateCore
import Testing

@Suite struct QuickActionsTests {
    @Test func saveLinkUsesTheCopiedLink() {
        #expect(
            QuickActions.saveLinkPath(clipboard: "look: https://example.com/a?b=1&c=2.")
                == "/links/save?via=shortcut&url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1%26c%3D2"
        )
    }

    @Test func saveLinkWithoutALinkOpensPasteAndSave() {
        #expect(QuickActions.saveLinkPath(clipboard: "just words") == "/links/save?paste=1")
        #expect(QuickActions.saveLinkPath(clipboard: nil) == "/links/save?paste=1")
    }

    @Test func saveLinkEncodesAccentsAndTakesABareAddress() {
        #expect(
            QuickActions.saveLinkPath(clipboard: "https://x.test/Café")
                == "/links/save?via=shortcut&url=https%3A%2F%2Fx.test%2FCaf%C3%A9"
        )
        #expect(
            QuickActions.saveLinkPath(clipboard: " example.com/a ")
                == "/links/save?via=shortcut&url=https%3A%2F%2Fexample.com%2Fa"
        )
    }

    @Test func everyActionOpensAPath() {
        #expect(QuickActions.all.map(\.title) == ["New Task", "Save Link", "Ask", "Ramble Tasks"])
        for action in QuickActions.all { #expect(action.path.hasPrefix("/")) }
    }
}
