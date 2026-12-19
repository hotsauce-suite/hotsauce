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

    @Test func editsRequireACompleteSelectionAndSuccessfulCleanup() {
        for mode in [DictationMode.clean, .voice] {
            for delivery in [
                SelectedText.delivery(hasSelectedText: true, isEditable: true, mode: mode, cleaned: false),
                SelectedText.delivery(hasSelectedText: true, isEditable: true, mode: mode, complete: false),
                SelectedText.delivery(hasSelectedText: true, isEditable: true, mode: mode, targetUnchanged: false),
            ] {
                #expect(delivery != .pasteInPlace)
            }
        }
        let almost = String(repeating: "a", count: 3_999)
        #expect(SelectedText.editableContext(almost) == almost)
        #expect(SelectedText.editableContext(almost + "a") == almost + "a")
        #expect(SelectedText.editableContext(almost + "aa") == nil)
        #expect(SelectedText.editableContext(almost + "  ") == nil)
        #expect(SelectedText.headerValue(almost + "🚀") == nil)
        #expect(SelectedText.replacement(" new ", in: "\t old \n") == "\t new \n")
    }

    @Test func encodesUTF8Base64Header() throws {
        #expect(SelectedText.headerValue("   ") == nil)
        let encoded = try #require(SelectedText.headerValue("  Hi Morgan — café 🚀  "))
        let data = try #require(Data(base64Encoded: encoded))
        #expect(String(data: data, encoding: .utf8) == "Hi Morgan — café 🚀")
    }

    @Test func sameAppStillNeedsTheOriginalFieldSelectionAndRange() {
        let range = NSRange(location: 5, length: 5)
        func matches(field: Bool = true, text: String? = "hello", at current: NSRange?) -> Bool {
            SelectedText.unchanged(sameField: field, original: "hello", range: range, current: text, currentRange: current)
        }
        #expect(matches(at: range))
        #expect(!matches(field: false, at: range))
        #expect(!matches(text: "other", at: range))
        #expect(!matches(at: NSRange(location: 8, length: 5)))
        #expect(!matches(at: nil))
    }

    @Test func onlyCurrentExplicitSettingsAuthorizeSelection() {
        let cases: [(DictationClient.Choices?, Bool)] = [
            (nil, false),
            (.init(speech: "device", cleanup: "off"), false),
            (.init(speech: "device", cleanup: "fast", cleanupAvailable: false), false),
            (.init(speech: "device", cleanup: "fast", cleanupAvailable: nil), false),
            (.init(speech: "device", cleanup: "unknown"), false),
            (.init(speech: "device", cleanup: "careful"), true),
            (.init(speech: "online", cleanup: "fast"), true),
        ]
        for (choices, expected) in cases {
            let allowed = SelectedText.permitted(by: choices)
            #expect(allowed == expected, "Unexpected selection permission for \(String(describing: choices))")
        }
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
