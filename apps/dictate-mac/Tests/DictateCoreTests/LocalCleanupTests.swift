import Foundation
import Testing
@testable import DictateCore

@Suite struct LocalCleanupTests {
    @Test func skipsPlainEnglishFromDownloadedModelUpToFortyWords() {
        let plain = "Can you check whether the Acme report covers the SSO section and send it to Dana before the review on Wednesday afternoon?"
        #expect(LocalCleanup.skipsCleanup(plain, language: "en", engine: .model))
        #expect(!LocalCleanup.skipsCleanup(plain, language: "en", engine: .apple))
        #expect(LocalCleanup.skipsCleanup("Sounds good, thanks.", language: "en", engine: .apple))
    }

    @Test func keepsCleanupForCuesStuttersLongTextAndThinPunctuation() {
        let needsCleanup = [
            "New paragraph.",
            "Scratch that.",
            "Ship it on Tuesday, no wait, Wednesday.",
            "Um, ship it on Wednesday.",
            "We should ship the the report on Wednesday.",
            "First, ship the report. Second, tell Dana.",
            "Email dana at hotsauce dot com about it.",
            "I talked to the team yesterday we decided to move the launch to Friday",
            (0..<41).map { "word\($0)" }.joined(separator: " "),
        ]
        for text in needsCleanup {
            #expect(!LocalCleanup.skipsCleanup(text, language: "en", engine: .model), "Expected cleanup for: \(text)")
        }
    }

    @Test func keepsThreeWordLimitForOtherLanguages() {
        #expect(LocalCleanup.skipsCleanup("Gracias, perfecto.", language: "es", engine: .model))
        #expect(!LocalCleanup.skipsCleanup("Enviamos el informe el miércoles por la tarde", language: "es", engine: .model))
        #expect(!LocalCleanup.skipsCleanup("Über über alles.", language: "de", engine: .model))
    }

    @Test func tidyShortAppliesDictionaryCasingAndChatPeriodRule() {
        #expect(
            LocalCleanup.tidyShort("Ask hotsauce.", appName: "Slack", appBundle: "com.tinyspeck.slackmacgap", dictionary: ["Hotsauce"])
                == "Ask Hotsauce"
        )
        #expect(
            LocalCleanup.tidyShort("Ask hotsauce.", appName: "Mail", appBundle: "com.apple.mail", dictionary: ["Hotsauce"])
                == "Ask Hotsauce."
        )
        #expect(
            LocalCleanup.tidyShort("First sentence. Second sentence.", appName: "Slack", appBundle: nil, dictionary: [])
                == "First sentence. Second sentence."
        )
    }
}
