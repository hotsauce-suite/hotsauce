import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I8.
@Suite struct HistoryTests {
    let history = History(defaults: UserDefaults(suiteName: "history-\(UUID())")!)

    @Test func keepsTheNewest50NewestFirst() {
        for i in 0..<60 { history.add("Dictation \(i)", id: "\(i)", at: Date(timeIntervalSince1970: Double(i))) }
        let entries = history.entries()
        #expect(entries.count == History.limit)
        #expect(entries.first?.text == "Dictation 59")
        #expect(entries.last?.text == "Dictation 10")
    }

    @Test func skipsEmptyTextAndClears() {
        history.add("   ")
        #expect(history.entries().isEmpty)
        history.add("Hello")
        #expect(history.entries().map(\.text) == ["Hello"])
        history.clear()
        #expect(history.entries().isEmpty)
    }
}
