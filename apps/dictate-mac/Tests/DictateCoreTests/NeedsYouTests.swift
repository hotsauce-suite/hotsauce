import Foundation
import Testing
@testable import DictateCore

/// Needs you in the Mac app (docs/PLAN-needs-you.md R8).
@Suite struct NeedsYouTests {
    let sign = NeedsYouItem(key: "sign:team:e1", kind: "sign", title: "NDA", why: "Priya asked you to sign", url: "/sign/team/e1")

    @Test func asksWithTheMembersOwnDate() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        // 01:30 UTC on the 11th is still the 10th in New York.
        let now = Date(timeIntervalSince1970: 1_765_416_600)
        #expect(NeedsYou.path(now: now, calendar: calendar) == "/api/needs-you?date=2025-12-10&zone=America/New_York")
    }

    @Test func readsTheServersReply() {
        let json = #"{"items":[{"key":"sign:team:e1","kind":"sign","title":"NDA","why":"Priya asked you to sign","url":"/sign/team/e1","at":"2026-12-10T10:00:00.000Z"},{"key":"sign:p:e2","kind":"sign","title":"Offer","why":"Use the link in your email","url":null,"at":"2026-12-10T10:00:00.000Z"}],"count":2,"updates":{"docs":[],"clips":[],"links":[]},"canMark":true}"#
        let reply = NeedsYou.decode(Data(json.utf8))
        #expect(reply?.count == 2)
        #expect(reply?.items.first == sign)
        #expect(reply?.items.last?.url == nil)
        #expect(NeedsYou.decode(Data("<html>".utf8)) == nil)
    }

    @Test func theBadgeIsShortAndHiddenAtZero() {
        #expect(NeedsYou.badge(0) == nil)
        #expect(NeedsYou.badge(3) == "3")
        #expect(NeedsYou.badge(99) == "99")
        #expect(NeedsYou.badge(140) == "99+")
    }

    @Test func menuLinesSayWhatEachIs() {
        #expect(NeedsYou.menuTitle(sign) == "Sign: NDA")
        let long = NeedsYouItem(key: "k", kind: "due", title: String(repeating: "a", count: 80), why: "", url: nil)
        let line = NeedsYou.menuTitle(long)
        #expect(line.hasPrefix("Task: "))
        #expect(line.hasSuffix("…"))
        #expect(line.count == "Task: ".count + NeedsYou.titleLimit)
        let wait = NeedsYouItem(key: "wait:d1:a@x.test", kind: "waiting", title: "Budget", why: "Waiting on Alice for 4 workdays", url: "/docs/team/docs/budget.md")
        #expect(NeedsYou.menuTitle(wait) == "Waiting: Budget")
        #expect(NeedsYou.heading(3) == "Needs you (3)")
        #expect(NeedsYou.heading(0) == "Nothing needs you right now")
    }

    @Test func aClickOpensThePageOnTheSuiteOnly() {
        #expect(NeedsYou.page(sign) == "/sign/team/e1")
        let none = NeedsYouItem(key: "k", kind: "sign", title: "x", why: "", url: nil)
        #expect(NeedsYou.page(none) == "/today")
        let elsewhere = NeedsYouItem(key: "k", kind: "mention", title: "x", why: "", url: "https://evil.example/x")
        #expect(NeedsYou.page(elsewhere) == "/today")
        let protocolRelative = NeedsYouItem(key: "k", kind: "mention", title: "x", why: "", url: "//evil.example/x")
        #expect(NeedsYou.page(protocolRelative) == "/today")
    }
}
