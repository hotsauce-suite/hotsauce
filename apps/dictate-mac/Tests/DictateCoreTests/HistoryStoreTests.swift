import Foundation
import Testing
@testable import DictateCore

@Suite struct HistoryStoreTests {
    @Test func onlyTheOriginalWorkspaceAndAccountMayReprocessARow() throws {
        let url = tempURL()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = HistoryStore(url: url)
        let first = try #require(URL(string: "https://one.example.com"))
        let second = try #require(URL(string: "https://two.example.com"))
        let owner = try #require(DictationOwner(server: first, account: "a@example.com"))
        let now = Date()
        var row = record("Today", daysAgo: 0, now: now)
        row.owner = owner
        store.add(row)
        store.add(record("Legacy", daysAgo: 1, now: now))
        store.flush()
        let reloaded = HistoryStore(url: url)
        #expect(reloaded.records.count == 2)
        #expect(reloaded.records(for: owner).map(\.text) == ["Today"])
        #expect(reloaded.records(for: nil).isEmpty)
        #expect(reloaded.records(for: DictationOwner(server: second, account: owner.account)).isEmpty)
        #expect(reloaded.records(for: DictationOwner(server: first, account: "b@example.com")).isEmpty)
    }

    @Test func webHistoryIsPrivateAfterCancellingAnAccountChange() throws {
        let server = try #require(URL(string: "https://one.example.com"))
        let owner = try #require(DictationOwner(server: server, account: "a@example.com"))
        let a = Data(#"{"account":"a@example.com"}"#.utf8)
        let b = Data(#"{"account":"b@example.com"}"#.utf8)
        #expect(owner.matchesWebSession(server: server, status: 200, body: a))
        #expect(!owner.matchesWebSession(server: server, status: 200, body: b))
        #expect(!owner.matchesWebSession(server: URL(string: "https://two.example.com"), status: 200, body: a))
        #expect(!owner.matchesWebSession(server: server, status: 401, body: a))
        #expect(!owner.matchesWebSession(server: server, status: 200, body: nil))
    }

    private func tempURL() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("hearth-dictate-test-\(UUID().uuidString)", isDirectory: true)
            .appendingPathComponent("history.json")
    }

    private func record(_ text: String, daysAgo: Double, now: Date, app: String = "Slack") -> DictationRecord {
        DictationRecord(date: now.addingTimeInterval(-daysAgo * 86_400), text: text, cleaned: true, appName: app, appBundle: "b.\(app)", audioMs: 3_000)
    }

    @Test func persistsNewestFirstInAPrivateFile() throws {
        let url = tempURL()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let now = Date()
        let store = HistoryStore(url: url)
        store.add(record("first one", daysAgo: 1, now: now))
        store.add(record("second one", daysAgo: 0, now: now))
        store.flush()
        let reopened = HistoryStore(url: url)
        #expect(reopened.records.map(\.text) == ["second one", "first one"])
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        #expect((attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        let dirAttrs = try FileManager.default.attributesOfItem(atPath: url.deletingLastPathComponent().path)
        #expect((dirAttrs[.posixPermissions] as? NSNumber)?.intValue == 0o700)
        // No temp files left behind.
        let files = try FileManager.default.contentsOfDirectory(atPath: url.deletingLastPathComponent().path)
        #expect(files == ["history.json"])
    }

    @Test func prunesPastTheRetention() {
        let url = tempURL()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let now = Date()
        let store = HistoryStore(url: url)
        for days in [0.5, 6.9, 7.1, 40] { store.add(record("d\(days)", daysAgo: days, now: now)) }
        #expect(store.prune(retentionDays: 7, now: now) == 2)
        store.flush()
        #expect(Set(HistoryStore(url: url).records.map(\.text)) == ["d0.5", "d6.9"])
    }

    @Test func clearRemovesTheFile() {
        let url = tempURL()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = HistoryStore(url: url)
        store.add(record("x", daysAgo: 0, now: Date()))
        store.clear()
        store.flush()
        #expect(store.records.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: url.path))
    }

    @Test func setsAsideAFileItCantRead() throws {
        let url = tempURL()
        let dir = url.deletingLastPathComponent()
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("{not json".utf8).write(to: url)
        let store = HistoryStore(url: url)
        #expect(store.records.isEmpty)
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        #expect(names.contains { $0.hasPrefix("history-unreadable-") })
        #expect(!names.contains("history.json"))
    }

    @Test func countsWords() {
        #expect(DictationRecord.wordCount("Ship it on Wednesday, don’t wait.") == 6)
        #expect(DictationRecord.wordCount("- one\n- two") == 2)
        #expect(DictationRecord.wordCount("") == 0)
        #expect(DictationRecord.wordCount("我们发布") == 4)
    }

    @Test func updatesInPlaceKeepingRawAndOriginalForSwitchBack() throws {
        let url = tempURL()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = HistoryStore(url: url)
        let initial = DictationRecord(
            date: Date(),
            text: "Ship it tomorrow.",
            cleaned: true,
            appName: "Slack",
            appBundle: "com.tinyspeck.slackmacgap",
            audioMs: 2_500,
            raw: "uh ship it tomorrow"
        )
        store.add(initial)

        let rewritten = try #require(store.update(id: initial.id, text: "Hey team, we are shipping tomorrow!", cleaned: true))
        #expect(rewritten.text == "Hey team, we are shipping tomorrow!")
        #expect(rewritten.raw == "uh ship it tomorrow")
        #expect(rewritten.originalText == "Ship it tomorrow.")
        #expect(rewritten.originalCleaned == true)
        #expect(rewritten.words == 6)
        #expect(store.records.count == 1)

        // Switching again to raw keeps the first originalText intact.
        let asSpoken = try #require(store.update(id: initial.id, text: "uh ship it tomorrow", cleaned: false))
        #expect(asSpoken.cleaned == false)
        #expect(asSpoken.originalText == "Ship it tomorrow.")
        #expect(asSpoken.originalCleaned == true)

        // Switching back to originalText clears originalText/originalCleaned.
        let reverted = try #require(store.update(id: initial.id, text: "Ship it tomorrow.", cleaned: true))
        #expect(reverted.originalText == nil)
        #expect(reverted.originalCleaned == nil)

        // Unknown id returns nil without changing anything.
        #expect(store.update(id: UUID(), text: "nope", cleaned: false) == nil)

        store.flush()
        let reopened = HistoryStore(url: url)
        #expect(reopened.records.first?.raw == "uh ship it tomorrow")
        #expect(reopened.records.first?.text == "Ship it tomorrow.")

        // Starting from an uncleaned ("as spoken") record preserves originalCleaned = false on switch-back.
        let uncleaned = DictationRecord(
            date: Date(),
            text: "draft the hiring plan",
            cleaned: false,
            appName: "Notes",
            appBundle: "com.apple.Notes",
            audioMs: 2_000,
            raw: "draft the hiring plan"
        )
        store.add(uncleaned)
        let cleanedUp = try #require(store.update(id: uncleaned.id, text: "Draft the hiring plan.", cleaned: true))
        #expect(cleanedUp.cleaned == true)
        #expect(cleanedUp.originalText == "draft the hiring plan")
        #expect(cleanedUp.originalCleaned == false)
        let backToRaw = try #require(store.update(id: uncleaned.id, text: "draft the hiring plan", cleaned: false))
        #expect(backToRaw.cleaned == false)
        #expect(backToRaw.originalText == nil)
        #expect(backToRaw.originalCleaned == nil)
    }

    @Test func decodesOlderHistoryWithoutRawOrOriginalFields() throws {
        let url = tempURL()
        let dir = url.deletingLastPathComponent()
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let legacyJSON = """
        [{"id":"6F1C2E9A-1B2C-4D5E-8F90-123456789ABC","date":"2026-11-17T12:00:00Z","text":"Legacy entry","cleaned":true,"appName":"Slack","appBundle":"com.tinyspeck.slackmacgap","audioMs":1500,"words":2,"timings":{}}]
        """
        try Data(legacyJSON.utf8).write(to: url)
        let store = HistoryStore(url: url)
        #expect(store.records.count == 1)
        #expect(store.records[0].text == "Legacy entry")
        #expect(store.records[0].raw == nil)
        #expect(store.records[0].originalText == nil)
        #expect(store.records[0].originalCleaned == nil)
    }
}

@Suite struct StatsTests {
    let now = Date(timeIntervalSince1970: 1_762_790_400) // 2025-11-10 16:00 UTC

    private func record(_ words: Int, audioSeconds: Int, daysAgo: Double, app: String?, bundle: String?) -> DictationRecord {
        DictationRecord(date: now.addingTimeInterval(-daysAgo * 86_400), text: Array(repeating: "word", count: words).joined(separator: " "), cleaned: true, appName: app, appBundle: bundle, audioMs: audioSeconds * 1000)
    }

    @Test func totalsTimeSavedAndWPM() {
        let records = [
            record(120, audioSeconds: 60, daysAgo: 1, app: "Slack", bundle: "s"),
            record(80, audioSeconds: 30, daysAgo: 2, app: "Mail", bundle: "m"),
            record(40, audioSeconds: 30, daysAgo: 3, app: "Slack", bundle: "s"),
        ]
        let stats = DictationStats.compute(records, since: nil)
        #expect(stats.dictations == 3)
        #expect(stats.totalWords == 240)
        #expect(stats.speakingMinutes == 2)
        #expect(stats.averageWPM == 120)
        // 240 words at 40 wpm is 6 minutes of typing, less 2 of speaking.
        #expect(stats.timeSavedMinutes == 4)
        #expect(stats.topApps == [.init(name: "Slack", bundle: "s", words: 160), .init(name: "Mail", bundle: "m", words: 80)])
    }

    @Test func respectsTheRange() {
        let records = [record(10, audioSeconds: 5, daysAgo: 1, app: "A", bundle: "a"), record(50, audioSeconds: 5, daysAgo: 10, app: "A", bundle: "a")]
        #expect(DictationStats.compute(records, since: now.addingTimeInterval(-7 * 86_400)).totalWords == 10)
        #expect(DictationStats.compute(records, since: nil).totalWords == 60)
    }

    @Test func timeSavedIsNeverNegativeAndWPMNeedsSpeech() {
        let slow = DictationStats.compute([record(5, audioSeconds: 60, daysAgo: 0, app: nil, bundle: nil)], since: nil)
        #expect(slow.timeSavedMinutes == 0)
        #expect(slow.topApps.first?.name == "Unknown app")
        let empty = DictationStats.compute([], since: nil)
        #expect(empty.averageWPM == 0)
        #expect(empty.timeSavedMinutes == 0)
    }

    @Test func monthActivityCountsWordsPerDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
        let records = [
            record(10, audioSeconds: 5, daysAgo: 0, app: "A", bundle: "a"),
            record(30, audioSeconds: 5, daysAgo: 0.1, app: "A", bundle: "a"),
            record(5, audioSeconds: 5, daysAgo: 2, app: "A", bundle: "a"),
            record(99, audioSeconds: 5, daysAgo: 40, app: "A", bundle: "a"),
        ]
        let month = MonthActivity.month(containing: now, records: records, calendar: calendar)
        #expect(month.days.count == 30) // November
        #expect(month.days[9].words == 40) // the 10th
        #expect(month.days[7].words == 5)
        #expect(month.activeDays == 2)
        #expect(month.firstWeekday == 7) // 1 November 2025 was a Saturday
        #expect(month.leadingBlanks == 5) // Mon…Fri empty: the grid starts on Monday
        #expect(month.level(for: month.days[9]) == 4)
        #expect(month.level(for: month.days[7]) == 1)
        #expect(month.level(for: month.days[0]) == 0)
    }

    @Test func activityGridStartsOnMonday() throws {
        var us = Calendar(identifier: .gregorian)
        us.locale = Locale(identifier: "en_US") // a region whose weeks start on Sunday
        #expect(MonthActivity.weekdaySymbols(calendar: us) == ["M", "T", "W", "T", "F", "S", "S"])
        // A month starting on Monday has no blanks; one starting on Sunday has six.
        #expect(MonthActivity(days: [], firstWeekday: 2).leadingBlanks == 0)
        #expect(MonthActivity(days: [], firstWeekday: 1).leadingBlanks == 6)
    }
}
