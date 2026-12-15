import Foundation

/// The member's Hotsauce server. The app has no built-in address: one app serves every
/// organization, so the member types theirs once (PLAN-iphone-dictation I3).
public enum Server {
    /// The server's origin (scheme, host, port) from what the member typed. A bare host gets
    /// https. Only https is accepted, and http for localhost (development).
    public static func origin(_ typed: String) -> URL? {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains(" ") else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard let url = URL(string: text),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(), !host.isEmpty, host.contains(".") || isLocal(host),
              url.user == nil, url.password == nil
        else { return nil }
        guard scheme == "https" || (scheme == "http" && isLocal(host)) else { return nil }
        var origin = URLComponents()
        origin.scheme = scheme
        origin.host = host
        origin.port = url.port
        return origin.url
    }

    static func isLocal(_ host: String) -> Bool {
        host == "localhost" || host == "127.0.0.1"
    }

    public static func healthURL(_ server: URL) -> URL {
        server.appendingPathComponent("api/health")
    }

    /// What `/api/health` says about a Hotsauce server: its product name (an organization can
    /// rename it) and version. Nil when the answer isn't a Hotsauce server's.
    public struct Health: Equatable, Sendable {
        public let product: String
        public let version: String?
    }

    public static func health(_ data: Data) -> Health? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["ok"] as? Bool == true
        else { return nil }
        let product = (object["productName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Hotsauce"
        return Health(product: product, version: object["version"] as? String)
    }

    /// The page that connects this iPhone: the member signs in there and approves.
    public static func connectURL(_ server: URL, state: String, today: Bool = false) -> URL {
        var components = URLComponents(url: server.appendingPathComponent("phone/connect"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "app", value: "ios"), URLQueryItem(name: "state", value: state)]
        if today { components.queryItems?.append(URLQueryItem(name: "view", value: "today")) }
        return components.url!
    }
}
