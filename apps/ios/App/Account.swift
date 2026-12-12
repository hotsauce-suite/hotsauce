import Foundation
import HotsauceKit
import Observation
import Security

/// Which server this iPhone dictates to, and its key. The key stays in this app's Keychain: the
/// keyboard never sees it (PLAN-iphone-dictation, slice 2).
@MainActor
@Observable
final class Account {
    private(set) var server: URL?
    private(set) var product = "Hotsauce"
    private(set) var key: String?

    private let defaults = UserDefaults.standard

    init() {
        server = defaults.string(forKey: "server").flatMap(URL.init(string:))
        product = defaults.string(forKey: "product") ?? "Hotsauce"
        key = Keychain.read()
    }

    var isConnected: Bool { server != nil && key != nil }

    func connect(server: URL, product: String, key: String) {
        guard Keychain.write(key) else { return }
        defaults.set(server.absoluteString, forKey: "server")
        defaults.set(product, forKey: "product")
        self.server = server
        self.product = product
        self.key = key
    }

    /// Revokes the key on the server (best effort) and forgets it here immediately.
    func disconnect() async {
        let server = self.server
        let key = self.key
        forget()
        if let server, let key {
            var request = URLRequest(url: server.appendingPathComponent("api/dictation/devices/self"), timeoutInterval: 15)
            request.httpMethod = "DELETE"
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
            _ = try? await URLSession.shared.data(for: request)
        }
    }

    /// The server refused the key: it was disconnected from Settings on the web.
    func forget() {
        Keychain.delete()
        key = nil
    }
}

enum Keychain {
    static let service = "work.hotsauce.app"
    static let account = "dictation-key"

    static func read() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func write(_ value: String) -> Bool {
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            // Readable once the phone has been unlocked after a restart, so dictating works with
            // the app in the background.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8),
        ]
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
