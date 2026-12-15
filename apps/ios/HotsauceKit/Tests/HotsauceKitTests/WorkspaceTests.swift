import Foundation
import Testing
@testable import HotsauceKit

@Suite struct WorkspaceTests {
    @Test func workspaceOnly() throws {
        let key = "hiw_" + String(repeating: "a", count: 43)
        let url = try #require(URL(string: "hotsauce://connect?state=test&token=\(key)"))
        #expect(WorkspaceClient.parse(url, state: "test") == key)
        #expect(WorkspaceClient.parse(url, state: "wrong") == nil)
        #expect(ConnectCallback.parse(url, expecting: "test", today: true) == nil)
        #expect(ConnectCallback.parse(url, expecting: "test") == nil)
        let server = try #require(Server.origin("team.example.com"))
        let api = WorkspaceClient(server: server, key: key)
        let r = try api.make(["spaces","me","file"], query:["path":"a/b & c.md"], method:"GET", body:nil)
        #expect(r.url?.path == "/api/spaces/me/file")
        #expect(r.url?.absoluteString.contains(key) == false)
        #expect(r.value(forHTTPHeaderField:"Authorization") == "Bearer " + key)
        #expect(throws: WorkspaceClient.Failure.self) {
            try api.make(["notes","..","id"], query:[:], method:"PATCH", body:nil)
        }
    }

    @Test func transcriptBesideMovedNote() {
        let note = "---\ntitle: Review\ntranscript: 'prior.transcript.md'\n---\n# Review"
        #expect(MeetingText.body(note) == "# Review")
        #expect(MeetingText.transcript("meetings/design/review.md", note: note) == "meetings/design/prior.transcript.md")
        #expect(MeetingText.transcript("meetings/a.md", note: "Text") == "meetings/a.transcript.md")
    }
}
