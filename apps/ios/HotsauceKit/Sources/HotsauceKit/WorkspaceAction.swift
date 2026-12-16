import Foundation
import Observation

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

/// A cold launch can deliver a shortcut before the scene is active. Consume it once,
/// and discard a stale shortcut at sign-in so it never opens on another account.
@MainActor
@Observable
public final class PendingShortcut {
    public static let shared = PendingShortcut()
    public var pending: WorkspaceAction?

    /// The shortcut to run now, once. `wait` keeps it for a later call instead, for a moment when
    /// it can't run yet (the listener still starting on a cold launch), so it isn't dropped.
    public func take(active: Bool, connected: Bool,
                     wait: (WorkspaceAction) -> Bool = { _ in false }) -> WorkspaceAction? {
        guard active, let action = pending else { return nil }
        if connected && wait(action) { return nil }
        pending = nil
        return connected ? action : nil
    }
}
