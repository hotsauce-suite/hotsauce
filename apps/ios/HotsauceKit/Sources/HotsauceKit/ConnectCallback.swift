import Foundation

/// Connecting this iPhone (PLAN-iphone-dictation I2). The app opens the server's connect page with
/// a fresh `state`; once the member approves, the page answers
/// `hotsauce://connect?state=…&token=hdt_…`, or `…&declined=1` for Not now. Only an answer carrying
/// the state this app sent counts, so another page can't slip a key of its own onto the phone.
public enum ConnectCallback: Equatable, Sendable {
    case connected(token: String)
    case declined

    public static let scheme = "hotsauce"

    /// A fresh state: 43 URL-safe characters from 32 random bytes.
    public static func newState() -> String {
        var generator = SystemRandomNumberGenerator()
        let bytes = (0..<32).map { _ in UInt8.random(in: 0...255, using: &generator) }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// What the page answered, or nil when the link isn't a connect answer for `state`.
    public static func parse(_ url: URL, expecting state: String, today: Bool = false) -> ConnectCallback? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == scheme,
              components.host?.lowercased() == "connect"
        else { return nil }
        let items = components.queryItems ?? []
        func value(_ name: String) -> String? { items.first(where: { $0.name == name })?.value }
        guard !state.isEmpty, value("state") == state else { return nil }
        if value("declined") == "1" { return .declined }
        guard let token = value("token"),
              today ? token.range(of: #"^hpt_[A-Za-z0-9_-]{20,128}$"#, options: .regularExpression) != nil : isDeviceKey(token) else { return nil }
        return .connected(token: token)
    }

    /// An iPhone's key is a Dictate key: `hdt_` and 20 to 128 URL-safe characters.
    public static func isDeviceKey(_ token: String) -> Bool {
        token.range(of: #"^hdt_[A-Za-z0-9_-]{20,128}$"#, options: .regularExpression) != nil
    }
}
