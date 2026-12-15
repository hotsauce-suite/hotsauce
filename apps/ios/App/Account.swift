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

    private(set) var todayKey: String?
    var hasServer: Bool { server != nil && (key != nil || todayKey != nil) }
    enum Tab { case today, dictate }
    var tab = Tab.today

    private let defaults = UserDefaults.standard

    init() {
        server = defaults.string(forKey: "server").flatMap(URL.init(string:))
        product = defaults.string(forKey: "product") ?? "Hotsauce"
        key = Keychain.read()
        todayKey = Keychain.read(today: true)
    }

    var isConnected: Bool { server != nil && key != nil }

    func connect(server: URL, product: String, key: String, today: Bool) -> Bool {
        guard !hasServer || self.server == server, Keychain.write(key, today: today) else { return false }
        defaults.set(server.absoluteString, forKey: "server")
        defaults.set(product, forKey: "product")
        self.server = server
        self.product = product
        if today { todayKey = key } else { self.key = key }
        return true
    }

    /// Revokes the key on the server (best effort) and forgets it here immediately.
    func disconnect(today: Bool = false) async {
        let server = self.server
        let key = today ? todayKey : self.key
        forget(today: today)
        if let server, let key {
            var request = URLRequest(url: server.appendingPathComponent("api/dictation/devices/self"), timeoutInterval: 15)
            request.httpMethod = "DELETE"
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
            _ = try? await URLSession.shared.data(for: request)
        }
    }

    /// The server refused the key: it was disconnected from Settings on the web.
    func forget(today: Bool = false) {
        Keychain.delete(today: today)
        if today { todayKey = nil } else { key = nil }
    }
}

enum Keychain {
    static let service = "work.hotsauce.app"
    static let account = "dictation-key"

    static func read(today: Bool = false) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: today ? "today-key" : account,
            kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func write(_ value: String, today: Bool) -> Bool {
        delete(today: today)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: today ? "today-key" : account,
            // Readable once the phone has been unlocked after a restart, so dictating works with
            // the app in the background.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8),
        ]
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    static func delete(today: Bool) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: today ? "today-key" : account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
