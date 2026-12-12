import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// How the member's words are written up: tidied, or exactly as heard.
public enum CleanupChoice: String, CaseIterable, Codable, Sendable {
    case clean
    case literal

    public var title: String {
        switch self {
        case .clean: "Clean up"
        case .literal: "Exactly as said"
        }
    }
}

/// `POST /api/dictation/transcribe`'s answer: only the text is used.
public struct Transcript: Decodable, Equatable, Sendable {
    public let text: String
    public let durationMs: Int?

    public init(text: String, durationMs: Int? = nil) {
        self.text = text
        self.durationMs = durationMs
    }
}

public enum TranscribeError: Error, Equatable, Sendable {
    /// The key was refused: connect this iPhone again.
    case notConnected
    /// No answer from the server; the same audio can be sent again.
    case network
    case server(status: Int, message: String)

    /// What the keyboard says.
    public var message: String {
        switch self {
        case .notConnected: "Open Hotsauce and connect again."
        case .network: "Couldn’t reach your server. Try again."
        case let .server(_, message): message
        }
    }

    public var canRetry: Bool {
        switch self {
        case .network: true
        case let .server(status, _): status >= 500 || status == 429
        case .notConnected: false
        }
    }
}

/// Sends one dictation (PLAN-iphone-dictation I4). Never logs the audio, the key or the text.
public struct TranscribeClient: Sendable {
    public let server: URL
    public let key: String
    /// The server answers within about a minute (45 s to hear, 15 s to tidy).
    public var timeout: TimeInterval = 90

    public init(server: URL, key: String) {
        self.server = server
        self.key = key
    }

    public func request(wav: Data, choice: CleanupChoice) -> URLRequest {
        var components = URLComponents(url: server.appendingPathComponent("api/dictation/transcribe"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "mode", value: choice.rawValue)]
        var request = URLRequest(url: components.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = wav
        return request
    }

    public static func decode(status: Int, body: Data) throws -> Transcript {
        if status == 401 { throw TranscribeError.notConnected }
        guard (200..<300).contains(status) else {
            throw TranscribeError.server(status: status, message: errorMessage(body) ?? "Your server answered \(status). Try again.")
        }
        guard let transcript = try? JSONDecoder().decode(Transcript.self, from: body) else {
            throw TranscribeError.server(status: status, message: "Your server answered with something unexpected.")
        }
        return transcript
    }

    static func errorMessage(_ body: Data) -> String? {
        struct Body: Decodable {
            struct Inner: Decodable { let message: String }
            let error: Inner
        }
        return (try? JSONDecoder().decode(Body.self, from: body))?.error.message
    }

    public func send(wav: Data, choice: CleanupChoice, session: URLSession = .shared) async throws -> Transcript {
        let body: Data
        let response: URLResponse
        do {
            (body, response) = try await session.data(for: request(wav: wav, choice: choice))
        } catch {
            throw TranscribeError.network
        }
        return try Self.decode(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: body)
    }
}
