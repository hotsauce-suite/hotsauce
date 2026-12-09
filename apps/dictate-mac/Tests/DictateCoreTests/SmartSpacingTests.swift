import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-dictate-polish.md, R1 to R6. The cases are shared with the web.

struct SpacingCase: Decodable, CustomTestStringConvertible, Sendable {
    let name: String
    let before: String?
    let after: String?
    let text: String
    let want: String
    var testDescription: String { name }
}

struct SpacingCases: Decodable {
    let keep: [String]
    let cases: [SpacingCase]

    static let shared: SpacingCases = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("fixtures/smart-spacing.json")
        let data = try! Data(contentsOf: url)
        return try! JSONDecoder().decode(SpacingCases.self, from: data)
    }()
}

@Suite struct SmartSpacingTests {
    @Test(arguments: SpacingCases.shared.cases)
    func fitsTheTextAroundTheCursor(_ c: SpacingCase) {
        let got = SmartSpacing.fit(c.text, before: c.before, after: c.after, keep: Set(SpacingCases.shared.keep))
        #expect(got == c.want, "\(c.name)")
    }

    @Test func remembersTheWordsToKeep() {
        let defaults = UserDefaults(suiteName: "smart-spacing-\(UUID())")!
        #expect(SmartSpacing.keptWords(defaults).isEmpty)
        SmartSpacing.remember(words: ["Rajiv", "Hotsauce", "Rajiv"], in: defaults)
        #expect(SmartSpacing.keptWords(defaults) == ["Rajiv", "Hotsauce"])
        SmartSpacing.forget(defaults)
        #expect(SmartSpacing.keptWords(defaults).isEmpty)
    }
}
