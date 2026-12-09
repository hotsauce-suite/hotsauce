import Foundation
import Testing
@testable import DictateCore

/// The suite's notifications in the Mac app (docs/PLAN-mac-notifications.md).
@Suite struct ServerNoticesTests {
    let briefcast = ServerNotice(id: 1_765_300_000_001, title: "Your Briefcast is ready", body: "Briefcast for Wednesday, December 9", url: "/briefcast", tag: "briefcast-2026-12-09")

    @Test func asksFromTheLastCursor() {
        #expect(ServerNotices.path(after: nil) == "/api/desktop/notifications")
        #expect(ServerNotices.path(after: 42) == "/api/desktop/notifications?after=42")
        #expect(ServerNotices.path(after: 42, ownMeetings: true) == "/api/desktop/notifications?after=42&own=meetings")
        #expect(ServerNotices.path(after: nil, ownMeetings: true) == "/api/desktop/notifications?own=meetings")
    }

    @Test func readsTheServersReply() {
        let json = #"{"cursor":1765300000001,"notices":[{"id":1765300000001,"title":"Your Briefcast is ready","body":"Briefcast for Wednesday, December 9","url":"/briefcast","tag":"briefcast-2026-12-09"}]}"#
        let reply = ServerNotices.decode(Data(json.utf8))
        #expect(reply?.cursor == 1_765_300_000_001)
        #expect(reply?.notices == [briefcast])
        #expect(ServerNotices.decode(Data("<html>".utf8)) == nil)
    }

    @Test func aClickOpensThePageOnTheSuiteOnly() {
        #expect(ServerNotices.page(briefcast) == "/briefcast")
        let elsewhere = ServerNotice(id: 2, title: "x", body: "", url: "https://evil.example/x", tag: "t")
        #expect(ServerNotices.page(elsewhere) == "/")
        let protocolRelative = ServerNotice(id: 3, title: "x", body: "", url: "//evil.example/x", tag: "t")
        #expect(ServerNotices.page(protocolRelative) == "/")
    }

    @Test func oneNotificationPerTagAndOneCursorPerWorkspace() {
        #expect(ServerNotices.identifier(briefcast) == "server briefcast-2026-12-09")
        #expect(ServerNotices.cursorKey(server: URL(string: "https://Team.example.com")!) == "notices.cursor.team.example.com")
    }
}
