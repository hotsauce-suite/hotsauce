import Foundation
import Testing
@testable import DictateCore

@Suite struct InsertionTargetTests {
    @Test func anEmptyCaretStillBelongsToOneFieldAndRange() {
        let caret = NSRange(location: 3, length: 0)
        func matches(_ current: NSRange?, text: String? = nil, sameField: Bool = true) -> Bool {
            SelectedText.unchanged(
                sameField: sameField, original: nil, range: caret, current: text, currentRange: current
            )
        }
        #expect(matches(caret))
        #expect(!matches(caret, sameField: false))
        #expect(!matches(NSRange(location: 4, length: 0)))
        #expect(!matches(NSRange(location: 3, length: 4), text: "chat"))
        #expect(!matches(caret, text: "chat"))
        #expect(!matches(nil))
        #expect(!SelectedText.unchanged(sameField: true, original: nil, range: nil, current: nil, currentRange: nil))
    }

    @Test func anUnverifiedInsertionCopiesInsteadOfPastingOrSending() {
        for mode in [DictationMode.clean, .literal, .voice] {
            let delivery = SelectedText.delivery(
                hasSelectedText: false, isEditable: true, mode: mode, targetUnchanged: false
            )
            #expect(delivery == .copyOnly(message: "Copied — press ⌘V"))
            #expect(SelectedText.delivery(hasSelectedText: false, isEditable: true, mode: mode) == .pasteInPlace)
        }
    }
}
