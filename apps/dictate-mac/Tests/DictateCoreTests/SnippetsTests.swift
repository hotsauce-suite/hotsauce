import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-voice-snippets.md, R3–R4: offline snippet expansion matching the server.
@Suite struct SnippetsTests {
    private let snippets = [
        VoiceSnippet(trigger: "my booking link", expansion: "https://hotsauce.work/book/morgan"),
        VoiceSnippet(trigger: "office address", expansion: "123 Main St\nSan Francisco, CA"),
        VoiceSnippet(trigger: "my name", expansion: "Morgan Holland"),
    ]

    @Test func expandsStandaloneAndDropsAsrTrailingPeriod() {
        #expect(Snippets.apply("My booking link.", snippets) == "https://hotsauce.work/book/morgan")
        #expect(Snippets.apply("My booking link .", snippets) == "https://hotsauce.work/book/morgan")
        #expect(Snippets.apply("office  address,", snippets) == "123 Main St\nSan Francisco, CA")
        let punctuated = [
            VoiceSnippet(trigger: "inc", expansion: "Incorporated"),
            VoiceSnippet(trigger: "inc.", expansion: "Inc. (LLC)"),
        ]
        #expect(Snippets.apply("inc.", punctuated) == "Inc. (LLC)")
        #expect(Snippets.apply("nothing here", []) == "nothing here")
    }

    @Test func expandsInlineAndAbsorbsStrayPeriodOnlyForUrlsAndMultiline() {
        #expect(
            Snippets.apply("Grab a time here: my booking link.", snippets)
                == "Grab a time here: https://hotsauce.work/book/morgan"
        )
        #expect(
            Snippets.apply("Send it to office address. Thanks!", snippets)
                == "Send it to 123 Main St\nSan Francisco, CA Thanks!"
        )
        #expect(
            Snippets.apply("Send it to office address. .env", snippets)
                == "Send it to 123 Main St\nSan Francisco, CA .env"
        )
        // Plain inline text keeps sentence punctuation.
        #expect(
            Snippets.apply("Tell them it is from my name.", snippets)
                == "Tell them it is from Morgan Holland."
        )
    }

    @Test func prefersLongerTriggerAndNeverChains() {
        let chained = [
            VoiceSnippet(trigger: "booking", expansion: "short"),
            VoiceSnippet(trigger: "my booking link", expansion: "https://hotsauce.work/book/booking"),
        ]
        #expect(
            Snippets.apply("Use my booking link or booking", chained)
                == "Use https://hotsauce.work/book/booking or short"
        )
    }

    @Test func keepsTheListOnThisMacUntilForgotten() throws {
        let defaults = try #require(UserDefaults(suiteName: "SnippetsTests"))
        defaults.removePersistentDomain(forName: "SnippetsTests")
        #expect(Snippets.cached(defaults).isEmpty)
        Snippets.save(snippets, in: defaults)
        #expect(Snippets.cached(defaults) == snippets)
        Snippets.forget(defaults)
        #expect(Snippets.cached(defaults).isEmpty)
    }

    @Test func readsSnippetListTheServerSends() throws {
        let body = #"{"mine":[],"team":[],"snippetList":[{"trigger":"my booking link","expansion":"https://hotsauce.work/book/morgan"}],"account":"a@x.test"}"#
        let words = try JSONDecoder().decode(DictationClient.Words.self, from: Data(body.utf8))
        #expect(words.snippetList == [VoiceSnippet(trigger: "my booking link", expansion: "https://hotsauce.work/book/morgan")])
        let old = try JSONDecoder().decode(DictationClient.Words.self, from: Data(#"{"mine":[],"team":[]}"#.utf8))
        #expect(old.snippetList == nil)
    }
}
