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
    private(set) var workspaceKey: String?
    var workspace: WorkspaceClient? {
        guard let server, let workspaceKey else { return nil }
        return WorkspaceClient(server: server, key: workspaceKey)
    }
    var newTask = false
    var voiceNote = false
    var hasServer: Bool { server != nil && (key != nil || todayKey != nil || workspaceKey != nil) }
    enum Tab { case today, meetings, tasks, notes, dictate }
    var tab = Tab.today

    private let defaults = UserDefaults.standard

    init() {
        server = defaults.string(forKey: "server").flatMap(URL.init(string:))
        product = defaults.string(forKey: "product") ?? "Hotsauce"
        // Keychain items can survive a reinstall. Never carry one to a newly typed origin.
        guard server != nil else {
            Keychain.delete()
            Keychain.delete(today: true)
            Keychain.delete(workspace: true)
            return
        }
        key = Keychain.read()
        todayKey = Keychain.read(today: true)
        workspaceKey = Keychain.read(workspace: true)
    }

    var isConnected: Bool { server != nil && key != nil }

    func connect(server: URL, product: String, key: String, today: Bool, workspace: Bool = false) -> Bool {
        guard !hasServer || self.server == server, Keychain.write(key, today: today, workspace: workspace) else { return false }
        defaults.set(server.absoluteString, forKey: "server")
        defaults.set(product, forKey: "product")
        self.server = server
        self.product = product
        if workspace { workspaceKey = key } else if today { todayKey = key } else { self.key = key }
        return true
    }

    func leaveWorkspace() async {
        let api = workspace
        PushCenter.shared.reset()
        Keychain.delete(workspace: true)
        workspaceKey = nil
        tab = .today
        newTask = false
        voiceNote = false
        _ = try? await api?.write(["tokens","iphone","self"], method: "DELETE")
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

    static func read(today: Bool = false, workspace: Bool = false) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: workspace ? "workspace-key" : today ? "today-key" : account,
            kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func write(_ value: String, today: Bool = false, workspace: Bool = false) -> Bool {
        delete(today: today, workspace: workspace)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: workspace ? "workspace-key" : today ? "today-key" : account,
            // Readable once the phone has been unlocked after a restart, so dictating and
            // screen-off background recording keep working while the phone is locked.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8),
        ]
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    static func delete(today: Bool = false, workspace: Bool = false) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: workspace ? "workspace-key" : today ? "today-key" : account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
