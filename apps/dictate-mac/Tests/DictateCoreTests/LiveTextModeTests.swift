import Foundation
import Testing
@testable import DictateCore

@Suite struct LiveTextModeTests {
    @Test func snippetsAcrossEveryWordBoundaryMatchTheFinalTranscript() {
        let snippet = VoiceSnippet(trigger: "my booking link", expansion: "https://example.test/book")
        let complete = "Here is my booking link."
        for first in ["Here is my", "Here is my booking"] {
            var tracker = LiveTypingTracker()
            #expect(tracker.nextChunk(committed: first, beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == "Here is")
            #expect(tracker.nextChunk(committed: complete, beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == " " + snippet.expansion)
            #expect(tracker.remainder(finalRaw: complete, beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == nil)
            #expect(tracker.typedText == Snippets.apply(complete, [snippet]))
        }

        var tracker = LiveTypingTracker()
        #expect(tracker.nextChunk(committed: "Here is MY   booking", beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == "Here is")
        #expect(tracker.remainder(finalRaw: "Here is my booking", beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == " my booking")
        var pending = LiveTypingTracker()
        #expect(pending.nextChunk(committed: "My booking", beforeCursor: nil, afterCursor: nil, snippets: [snippet]) == nil)
        #expect(!pending.typedAny)
    }

    @Test func writeItOutUsesPreviewInsteadOfLiveTyping() {
        #expect(LiveTextMode.preview.effective(for: .clean) == .preview)
        #expect(LiveTextMode.type.effective(for: .clean) == .type)
        #expect(LiveTextMode.type.effective(for: .literal) == .type)
        #expect(LiveTextMode.type.effective(for: .voice) == .preview)
        #expect(LiveTextMode.off.effective(for: .voice) == .off)
    }

    @Test func liveTypingEmitsOnlyNewSettledPhrasesWithSmartSpacingAndFixes() {
        var tracker = LiveTypingTracker()
        let fixes = [WordFix(heard: "hot sauce", write: "Hotsauce")]

        let first = tracker.nextChunk(
            committed: "Hello hot sauce.",
            beforeCursor: "Earlier sentence.",
            afterCursor: nil,
            fixes: fixes
        )
        #expect(first == " Hello Hotsauce.")
        #expect(tracker.typedAny)

        // Repeating the same committed text emits nothing.
        #expect(tracker.nextChunk(committed: "Hello hot sauce.", beforeCursor: "Earlier sentence.", afterCursor: nil, fixes: fixes) == nil)

        // Second settled phrase gets a single leading space.
        let second = tracker.nextChunk(
            committed: "Hello hot sauce. How are you?",
            beforeCursor: "Earlier sentence.",
            afterCursor: nil,
            fixes: fixes
        )
        #expect(second == " How are you?")

        // Remainder appends only what wasn't typed live yet.
        let tail = tracker.remainder(
            finalRaw: "Hello hot sauce. How are you? Doing great.",
            beforeCursor: "Earlier sentence.",
            afterCursor: "Next",
            fixes: fixes
        )
        #expect(tail == " Doing great. ")
    }

    @Test func liveTypingReturnsNilRemainderWhenNothingWasTypedLive() {
        var tracker = LiveTypingTracker()
        #expect(tracker.remainder(finalRaw: "Quick note.", beforeCursor: "", afterCursor: nil) == nil)
    }

    @Test func liveTypingRecoversTailWhenEarlierFormattingDiffersOnFallback() {
        var tracker = LiveTypingTracker()
        _ = tracker.nextChunk(
            committed: "We need 2 more weeks to finish.",
            beforeCursor: "",
            afterCursor: nil
        )
        let tail = tracker.remainder(
            finalRaw: "We need two more weeks to finish. Let us ship Friday.",
            beforeCursor: "",
            afterCursor: nil
        )
        #expect(tail == " Let us ship Friday.")
    }

    @Test func livePreviewTailKeepsNewestWordsAndInterimVisible() {
        let short = LivePreviewText.tail(committed: "Hello world.", interim: "testing", maxChars: 140)
        #expect(short.committed == "Hello world.")
        #expect(short.interim == "testing")

        let longCommitted = String(repeating: "word ", count: 40)
        let trimmed = LivePreviewText.tail(committed: longCommitted, interim: "right now", maxChars: 40)
        #expect(trimmed.interim == "right now")
        #expect(trimmed.committed.hasPrefix("… "))
        #expect(trimmed.committed.count + 1 + trimmed.interim.count <= 42)
    }
}
