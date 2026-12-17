import Foundation

/// Short-lived scoped ASR grant minted by `POST /api/dictation/direct-token` so the Mac app can
/// stream audio straight to Deepgram's nearest edge without proxying through the Hotsauce server.
public struct DirectSpeechGrant: Codable, Equatable, Sendable {
    public let provider: String
    public let token: String
    public let expiresAt: Date
    public let url: URL
    public let model: String
    public let keyterms: [String]

    public init(
        provider: String,
        token: String,
        expiresAt: Date,
        url: URL,
        model: String,
        keyterms: [String]
    ) {
        self.provider = provider
        self.token = token
        self.expiresAt = expiresAt
        self.url = url
        self.model = model
        self.keyterms = keyterms
    }

    /// True while the token still has at least `leeway` seconds left for a WebSocket handshake.
    public func isUsable(now: Date = Date(), leeway: TimeInterval = 60) -> Bool {
        provider == "deepgram" && !token.isEmpty && expiresAt.timeIntervalSince(now) > leeway
    }
}

/// Wire helpers for direct `wss://api.deepgram.com/v1/listen` streaming.
public enum DirectDeepgram {
    public enum Event: Equatable, Sendable {
        case segment(text: String, start: Double, isFinal: Bool, fromFinalize: Bool)
        case finalizeEmpty
        case metadata
        case other
    }

    public static let finalizeMessage = #"{"type":"Finalize"}"#
    public static let closeStreamMessage = #"{"type":"CloseStream"}"#
    public static let keepAliveMessage = #"{"type":"KeepAlive"}"#

    public static func listenURL(grant: DirectSpeechGrant, language: String? = nil) -> URL? {
        guard var components = URLComponents(url: grant.url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        var items: [URLQueryItem] = [
            URLQueryItem(name: "encoding", value: "linear16"),
            URLQueryItem(name: "sample_rate", value: "16000"),
            URLQueryItem(name: "channels", value: "1"),
            URLQueryItem(name: "interim_results", value: "true"),
            URLQueryItem(name: "smart_format", value: "true"),
            URLQueryItem(name: "endpointing", value: "300"),
            URLQueryItem(name: "model", value: grant.model),
        ]
        if let language, !language.isEmpty {
            items.append(URLQueryItem(name: "language", value: language))
        }
        for term in grant.keyterms {
            items.append(URLQueryItem(name: "keyterm", value: term))
        }
        components.queryItems = items
        return components.url
    }

    private struct ResultsMessage: Decodable {
        struct Channel: Decodable {
            struct Alternative: Decodable {
                let transcript: String
            }
            let alternatives: [Alternative]
        }
        let type: String
        let start: Double?
        let isFinal: Bool?
        let fromFinalize: Bool?
        let channel: Channel?

        enum CodingKeys: String, CodingKey {
            case type, start, channel
            case isFinal = "is_final"
            case fromFinalize = "from_finalize"
        }
    }

    public static func parseMessage(_ text: String) -> Event {
        guard let data = text.data(using: .utf8),
              let message = try? JSONDecoder().decode(ResultsMessage.self, from: data)
        else { return .other }
        if message.type == "Metadata" { return .metadata }
        guard message.type == "Results",
              let raw = message.channel?.alternatives.first?.transcript
        else { return .other }
        let fromFinalize = message.fromFinalize ?? false
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return fromFinalize ? .finalizeEmpty : .other
        }
        return .segment(
            text: trimmed,
            start: message.start ?? 0,
            isFinal: message.isFinal ?? false,
            fromFinalize: fromFinalize
        )
    }

    public static func assembleTranscript(_ finals: [(start: Double, text: String)]) -> String {
        finals
            .sorted { $0.start < $1.start }
            .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
    }
}
