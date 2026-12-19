import Foundation
import Testing
@testable import DictateCore

@Suite struct SelectedTextTests {
    @Test func normalizesTrimsAndCapsAt4000Characters() {
        #expect(SelectedText.normalize(nil) == nil)
        #expect(SelectedText.normalize("   \n\t  ") == nil)
        #expect(SelectedText.normalize("  Hello world \n") == "Hello world")
        let long = String(repeating: "a", count: 4_500)
        #expect(SelectedText.normalize(long)?.utf16.count == 4_000)
        let emojis = String(repeating: "🚀", count: 2_500)
        let cappedEmojis = SelectedText.normalize(emojis)
        #expect(cappedEmojis?.utf16.count == 4_000)
        #expect(cappedEmojis?.count == 2_000)
        let boundary = String(repeating: "a", count: 3_999) + "🚀"
        #expect(SelectedText.normalize(boundary)?.utf16.count == 3_999)
    }

    @Test func encodesUTF8Base64Header() throws {
        #expect(SelectedText.headerValue("   ") == nil)
        let encoded = try #require(SelectedText.headerValue("  Hi Morgan — café 🚀  "))
        let data = try #require(Data(base64Encoded: encoded))
        #expect(String(data: data, encoding: .utf8) == "Hi Morgan — café 🚀")
    }

    @Test func enabledOnlyInCleanAndVoiceWithCleanupOn() {
        #expect(SelectedText.isEnabled(mode: .clean, cleanupEnabled: true))
        #expect(SelectedText.isEnabled(mode: .voice, cleanupEnabled: true))
        #expect(!SelectedText.isEnabled(mode: .literal, cleanupEnabled: true))
        #expect(!SelectedText.isEnabled(mode: .clean, cleanupEnabled: false))
        #expect(!SelectedText.isEnabled(mode: .voice, cleanupEnabled: false))
    }

    @Test func deliveryCopiesReadOnlySelectionsAndPastesEditableOnes() {
        #expect(SelectedText.delivery(hasSelectedText: false, isEditable: false, mode: .voice) == .pasteInPlace)
        #expect(SelectedText.delivery(hasSelectedText: true, isEditable: true, mode: .clean) == .pasteInPlace)
        #expect(SelectedText.delivery(hasSelectedText: true, isEditable: true, mode: .voice) == .pasteInPlace)
        #expect(
            SelectedText.delivery(hasSelectedText: true, isEditable: false, mode: .voice, cleaned: true)
                == .copyOnly(message: "Reply copied — paste in your reply box")
        )
        #expect(
            SelectedText.delivery(hasSelectedText: true, isEditable: false, mode: .voice, cleaned: false)
                == .copyOnly(message: "Copied — press ⌘V")
        )
        #expect(
            SelectedText.delivery(hasSelectedText: true, isEditable: false, mode: .clean)
                == .copyOnly(message: "Copied — press ⌘V")
        )
    }
}
