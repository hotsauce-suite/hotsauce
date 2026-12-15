import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The same limited summary as the phone widgets. No documents or meeting notes.
public struct TodaySummary: Decodable, Sendable {
    public struct Meeting: Decodable, Sendable {
        public let title, start, end: String
        public let joinUrl: String?
        public var link: URL? {
            guard let joinUrl, let url = URL(string: joinUrl), url.scheme == "https",
                  url.host != nil, url.user == nil, url.password == nil else { return nil }
            return url
        }
        public var starts: Date? {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return f.date(from: start) ?? ISO8601DateFormatter().date(from: start)
        }
    }
    public struct Item: Decodable, Sendable, Hashable {
        public let space, id, title: String
        public let due: String?
    }
    public struct Weather: Decodable, Sendable {
        public let place: String?
        public let temperature: Double
    }
    public let date: String
    public let calendarConnected: Bool
    public let meeting: Meeting?
    public let meetingsLeft, tasksDue: Int
    public let tasks: [Item]
    public let weather: Weather?
}

public struct TodayClient: Sendable {
    let server: URL
    let key: String
    public init(server: URL, key: String) {
        self.server = server
        self.key = key
    }

    public enum Failure: Error { case disconnected, unavailable }

    func summaryRequest(now: Date, zone: TimeZone) throws -> URLRequest {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard let day = calendar.dateInterval(of: .day, for: now) else { throw Failure.unavailable }
        let local = DateFormatter()
        local.locale = Locale(identifier: "en_US_POSIX")
        local.calendar = calendar
        local.timeZone = zone
        local.dateFormat = "yyyy-MM-dd"
        let iso = ISO8601DateFormatter()
        let url = server.appending(path: "api/widgets/today").appending(queryItems: [
            URLQueryItem(name: "date", value: local.string(from: now)),
            URLQueryItem(name: "from", value: iso.string(from: day.start)),
            URLQueryItem(name: "to", value: iso.string(from: day.end))
        ])
        return request(url)
    }

    func completionRequest(_ item: TodaySummary.Item) throws -> URLRequest {
        let parts = [item.space, item.id]
        guard parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") })
        else { throw Failure.unavailable }
        var r = request(server.appending(path: "api/tasks").appending(component: item.space)
            .appending(component: item.id).appending(component: "complete"))
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONEncoder().encode(["tz": TimeZone.current.identifier])
        return r
    }

    private func request(_ url: URL) -> URLRequest {
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        r.httpShouldHandleCookies = false
        r.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        return r
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.unavailable }
        if http.statusCode == 401 { throw Failure.disconnected }
        guard (200..<300).contains(http.statusCode) else { throw Failure.unavailable }
        return data
    }

    public func load() async throws -> TodaySummary {
        let data = try await send(summaryRequest(now: Date(), zone: .current))
        return try JSONDecoder().decode(TodaySummary.self, from: data)
    }

    public func complete(_ item: TodaySummary.Item) async throws {
        _ = try await send(completionRequest(item))
    }
}
