import Foundation
import Testing
@testable import HotsauceKit

@Suite struct TodayTests {
    let server = URL(string: "https://team.example.com")!
    @Test func separateConsent() throws {
        let state = ConnectCallback.newState()
        let url = Server.connectURL(server, state: state, today: true)
        #expect(url.absoluteString.contains("view=today"))
        let token = "hpt_" + String(repeating: "a", count: 32)
        let callback = try #require(URL(string: "hotsauce://connect?state=\(state)&token=\(token)"))
        #expect(ConnectCallback.parse(callback, expecting: state, today: true) == .connected(token: token))
        #expect(ConnectCallback.parse(callback, expecting: state) == nil)
        #expect(ConnectCallback.parse(callback, expecting: "wrong", today: true) == nil)
    }

    @Test func localDaySpansSpringForward() throws {
        let now = try #require(ISO8601DateFormatter().date(from: "2026-03-09T02:00:00Z"))
        let zone = try #require(TimeZone(identifier: "America/New_York"))
        let request = try TodayClient(server: server, key: "test").summaryRequest(now: now, zone: zone)
        let url = try #require(request.url)
        let parts = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        #expect(parts.path == "/api/widgets/today")
        #expect(parts.queryItems == [
            URLQueryItem(name: "date", value: "2026-03-08"),
            URLQueryItem(name: "from", value: "2026-03-08T05:00:00Z"),
            URLQueryItem(name: "to", value: "2026-03-09T04:00:00Z")
        ])
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test")
    }

    @Test func summaryAndCompletion() throws {
        let data = Data(#"{"date":"2026-12-15","calendarConnected":true,"meeting":{"title":"Sync","start":"2026-12-15T15:00:00.000Z","end":"2026-12-15T15:30:00Z","joinUrl":"file:///x"},"meetingsLeft":1,"tasksDue":1,"tasks":[{"space":"team","id":"abc","title":"Call"}]}"#.utf8)
        let day = try JSONDecoder().decode(TodaySummary.self, from: data)
        #expect(day.meeting?.link == nil)
        #expect(day.meeting?.starts != nil)
        let client = TodayClient(server: server, key: "test")
        let request = try client.completionRequest(#require(day.tasks.first))
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/api/tasks/team/abc/complete")
        #expect(throws: TodayClient.Failure.self) {
            try client.completionRequest(.init(space: "..", id: "abc", title: "Call", due: nil))
        }
    }
}
