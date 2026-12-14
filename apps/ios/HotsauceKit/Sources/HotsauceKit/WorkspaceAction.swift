import Foundation

/// Open the signed-in website. The keyboard's dictation key stays in the app.
public enum WorkspaceAction: String, CaseIterable, Sendable {
    case voiceNote = "/dictate/voice?start=1"
    case newTask = "/tasks?new=1"
    case saveLink = "/links/save?paste=1"
    case today = "/today"

    public func url(on server: URL) -> URL {
        // Only fixed, root-relative routes from this enum are resolved against the saved origin.
        URL(string: rawValue, relativeTo: server)!.absoluteURL
    }
}
