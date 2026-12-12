import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I7: the Mac app's cases (docs/PLAN-dictate-polish.md, R1 to R6), shared
// with the Mac and the web.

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
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("dictate-mac/Tests/fixtures/smart-spacing.json")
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
}
