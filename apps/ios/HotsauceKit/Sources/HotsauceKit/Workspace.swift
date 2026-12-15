import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct WorkspaceClient: Sendable {
    public let server: URL
    private let key: String
    public init(server: URL, key: String) {
        self.server = server
        self.key = key
    }

    public enum Failure: LocalizedError {
        case expired, conflict, unavailable, invalid
        public var errorDescription: String? {
            switch self {
            case .expired: return "Workspace access expired. Disconnect and connect again."
            case .conflict: return "This changed on another device. Copy your edits and reopen the latest version."
            case .unavailable: return "The server couldn’t finish this request. Check your connection and try again."
            case .invalid: return "Check the fields and try again."
            }
        }
    }

    public static func parse(_ url: URL, state: String) -> String? {
        guard !state.isEmpty, url.scheme == "hotsauce", url.host == "connect",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              items.first(where: { $0.name == "state" })?.value == state,
              !items.contains(where: { $0.name == "declined" }),
              let value = items.first(where: { $0.name == "token" })?.value,
              value.range(of: #"^hiw_[A-Za-z0-9_-]{32,128}$"#, options: .regularExpression) != nil
        else { return nil }
        return value
    }

    public func socketAuth() throws -> String {
        String(decoding: try JSONEncoder().encode(["type":"auth","token":key]), as: UTF8.self)
    }

    func make(_ parts: [String], query: [String:String], method: String, body: Data?) throws -> URLRequest {
        var url = server.appending(component: "api")
        for part in parts {
            guard !part.isEmpty, part != "..", part != ".", !part.contains("/") else { throw Failure.invalid }
            url.append(component: part)
        }
        if !query.isEmpty { url.append(queryItems: query.map { URLQueryItem(name: $0.key, value: $0.value) }) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.httpShouldHandleCookies = false
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        return request
    }

    public func read<T: Decodable>(_ path: [String], _ query: [String:String] = [:]) async throws -> T {
        let data = try await send(make(path, query: query, method: "GET", body: nil))
        return try JSONDecoder().decode(T.self, from: data)
    }

    @discardableResult
    public func write(_ path: [String], method: String = "POST", fields: [String:String] = [:]) async throws -> Data {
        try await send(make(path, query: [:], method: method, body: JSONEncoder().encode(fields)))
    }

    public func register(device: String, sandbox: Bool) async throws {
        struct Registration: Encodable { let device: String; let sandbox: Bool }
        let data = try JSONEncoder().encode(Registration(device: device, sandbox: sandbox))
        _ = try await send(make(["tokens","iphone","push"], query: [:], method: "POST", body: data))
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200, 201, 204: return data
        case 401: throw Failure.expired
        case 409, 412: throw Failure.conflict
        case 400, 422: throw Failure.invalid
        default: throw Failure.unavailable
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public enum MeetingText {
    public static func body(_ text: String) -> String {
        guard text.hasPrefix("---\n"), let end = text.range(of: "\n---\n") else { return text }
        return String(text[end.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func transcript(_ path: String, note: String) -> String {
        let file = path as NSString
        if note.hasPrefix("---\n"), let end = note.range(of: "\n---\n"),
           let line = note[..<end.lowerBound].split(separator: "\n").first(where: { $0.hasPrefix("transcript:") }) {
            let name = line.dropFirst("transcript:".count).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            if !name.contains("/"), name.hasSuffix(".md") {
                return (file.deletingLastPathComponent as NSString).appendingPathComponent(name)
            }
        }
        return file.deletingPathExtension + ".transcript.md"
    }
}
