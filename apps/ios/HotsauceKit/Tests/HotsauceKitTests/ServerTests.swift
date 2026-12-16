import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I3.
@Suite struct ServerTests {
    @MainActor @Test func shortcutsWaitForTheSceneAndRunOnce() {
        let shortcuts = PendingShortcut()
        shortcuts.pending = .voiceNote
        #expect(shortcuts.take(active: false, connected: true) == nil)
        #expect(shortcuts.take(active: true, connected: true) == .voiceNote)
        #expect(shortcuts.take(active: true, connected: true) == nil)
        shortcuts.pending = .saveLink
        #expect(shortcuts.take(active: true, connected: false) == nil)
        #expect(shortcuts.take(active: true, connected: true) == nil)
    }

    @MainActor @Test func aShortcutThatCantRunYetWaitsInsteadOfBeingDropped() {
        let shortcuts = PendingShortcut()
        shortcuts.pending = .voiceNote
        var starting = true
        #expect(shortcuts.take(active: true, connected: true, wait: { $0 == .voiceNote && starting }) == nil)
        #expect(shortcuts.pending == .voiceNote)
        starting = false
        #expect(shortcuts.take(active: true, connected: true, wait: { $0 == .voiceNote && starting }) == .voiceNote)
        #expect(shortcuts.pending == nil)
        // Not connected: dropped, as before, whatever the wait says.
        shortcuts.pending = .voiceNote
        #expect(shortcuts.take(active: true, connected: false, wait: { _ in true }) == nil)
        #expect(shortcuts.pending == nil)
    }

    @Test func workspaceActionsUseTheConnectedOrigin() throws {
        let server = try #require(Server.origin("team.example.com:8443"))
        let addresses = WorkspaceAction.allCases.map { $0.url(on: server).absoluteString }
        #expect(addresses == [
            "https://team.example.com:8443/dictate/voice?start=1",
            "https://team.example.com:8443/tasks?new=1",
            "https://team.example.com:8443/links/save?paste=1",
            "https://team.example.com:8443/today",
        ])
    }

    @Test(arguments: [
        ("hotsauce.example.com", "https://hotsauce.example.com"),
        (" https://Hotsauce.Example.com/today?x=1 ", "https://hotsauce.example.com"),
        ("https://team.example.com:8443/", "https://team.example.com:8443"),
        ("http://localhost:3000", "http://localhost:3000"),
    ])
    func cleansAnAddressToItsOrigin(_ typed: String, _ want: String) {
        #expect(Server.origin(typed)?.absoluteString == want)
    }

    @Test(arguments: ["", "http://hotsauce.example.com", "ftp://example.com", "not a server", "https://user:pw@example.com", "intranet"])
    func refusesAddressesItWontTalkTo(_ typed: String) {
        #expect(Server.origin(typed) == nil)
    }

    @Test func readsTheHealthCheck() {
        let body = Data(#"{"ok":true,"version":"0.93.0","productName":"Pepper","orgName":"Example"}"#.utf8)
        #expect(Server.health(body) == Server.Health(product: "Pepper", version: "0.93.0"))
        #expect(Server.health(Data(#"{"ok":true}"#.utf8))?.product == "Hotsauce")
        #expect(Server.health(Data("<html>".utf8)) == nil)
        #expect(Server.health(Data(#"{"status":"up"}"#.utf8)) == nil)
    }

    @Test func opensTheConnectPageForTheApp() {
        let url = Server.connectURL(URL(string: "https://hotsauce.example.com")!, state: "s123")
        #expect(url.absoluteString == "https://hotsauce.example.com/phone/connect?app=ios&state=s123")
        #expect(Server.healthURL(URL(string: "https://hotsauce.example.com")!).absoluteString == "https://hotsauce.example.com/api/health")
    }
}
