import Foundation

public enum TaskLayout: String, CaseIterable {
    case list, board

    public var key: String { self == .list ? "1" : "2" }
    public var title: String { self == .list ? "As List" : "As Board" }

    public static func supports(_ url: URL?) -> Bool {
        guard let parts = url?.path(percentEncoded: true).split(separator: "/") else { return false }
        return parts == ["tasks"] || (parts.count == 4 && parts[0] == "tasks" && parts[1] == "project")
    }
}
