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

    @Test func plainDictationPastesWhenAppDoesNotExposeEditableAccessibilityRanges() {
        // Browser / Electron contenteditable / terminal: no selection, no verifiable AX caret.
        let safe = SelectedText.targetSafeToPaste(
            hasSelectedText: false,
            isEditable: false,
            canVerifyCaret: false,
            sameTarget: false,
            freshHasSelection: false
        )
        #expect(safe)
        for mode in [DictationMode.clean, .literal, .voice] {
            #expect(
                SelectedText.delivery(
                    hasSelectedText: false, isEditable: false, mode: mode, targetUnchanged: safe
                ) == .pasteInPlace
            )
        }

        // Also cover editable fields that do not expose AXSelectedTextRange (e.g. Chromium AXTextArea).
        #expect(
            SelectedText.targetSafeToPaste(
                hasSelectedText: false,
                isEditable: true,
                canVerifyCaret: false,
                sameTarget: false,
                freshHasSelection: false
            )
        )
        #expect(
            !SelectedText.targetSafeToPaste(
                hasSelectedText: false,
                isEditable: true,
                canVerifyCaret: false,
                sameTarget: false,
                freshHasSelection: true
            )
        )

        // Still refuse to overwrite if a selection appeared while dictating.
        let selectionAppeared = SelectedText.targetSafeToPaste(
            hasSelectedText: false,
            isEditable: false,
            canVerifyCaret: false,
            sameTarget: false,
            freshHasSelection: true
        )
        #expect(!selectionAppeared)
        #expect(
            SelectedText.delivery(
                hasSelectedText: false, isEditable: false, mode: .clean, targetUnchanged: selectionAppeared
            ) == .copyOnly(message: "Copied — press ⌘V")
        )
    }

    @Test func verifiableCaretsAndEditableSelectionsStillRequireMatchingTarget() {
        // Native field that exposed a verifiable caret at key-down must still match.
        #expect(
            SelectedText.targetSafeToPaste(
                hasSelectedText: false, isEditable: true, canVerifyCaret: true,
                sameTarget: true, freshHasSelection: false
            )
        )
        #expect(
            !SelectedText.targetSafeToPaste(
                hasSelectedText: false, isEditable: true, canVerifyCaret: true,
                sameTarget: false, freshHasSelection: false
            )
        )

        // Editable selections always require positive verification before overwriting.
        #expect(
            SelectedText.targetSafeToPaste(
                hasSelectedText: true, isEditable: true, canVerifyCaret: true,
                sameTarget: true, freshHasSelection: true
            )
        )
        #expect(
            !SelectedText.targetSafeToPaste(
                hasSelectedText: true, isEditable: true, canVerifyCaret: false,
                sameTarget: false, freshHasSelection: false
            )
        )

        // Read-only selections pass through so delivery shows the read-only copy message.
        #expect(
            SelectedText.targetSafeToPaste(
                hasSelectedText: true, isEditable: false, canVerifyCaret: false,
                sameTarget: false, freshHasSelection: false
            )
        )
    }
}
