import Foundation

/// The newest dictations, text only, on this iPhone (PLAN-iphone-dictation I8). The app lists them
/// so text that didn't land can be copied; nothing else keeps them.
public struct History {
    public static let limit = 50

    public struct Entry: Codable, Equatable, Identifiable, Sendable {
        public let id: String
        public let text: String
        public let at: Date

        public init(id: String, text: String, at: Date) {
            self.id = id
            self.text = text
            self.at = at
        }
    }

    static let key = "history"
    let defaults: UserDefaults

    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    /// Newest first.
    public func entries() -> [Entry] {
        defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Entry].self, from: $0) } ?? []
    }

    public func add(_ text: String, id: String = UUID().uuidString, at: Date = Date()) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = entries().filter { $0.id != id }
        list.insert(Entry(id: id, text: trimmed, at: at), at: 0)
        save(Array(list.prefix(Self.limit)))
    }

    public func clear() {
        defaults.removeObject(forKey: Self.key)
    }

    private func save(_ list: [Entry]) {
        defaults.set(try? JSONEncoder().encode(list), forKey: Self.key)
    }
}
