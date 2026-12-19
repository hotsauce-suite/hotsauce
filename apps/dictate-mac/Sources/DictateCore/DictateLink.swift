import Foundation

/// Links that start and stop dictation, for Apple Shortcuts, Raycast, a Stream Deck or a web page
/// (docs/PLAN-dictate-polish.md, R14; docs/PLAN-dictate-pause-resume.md, R1):
/// `hotsauce://dictate/start`, `/stop`, `/toggle`, `/cancel`, `/pause`.
/// A dictation started by a link is hands-free: it runs until a link, the dictation key or the
/// send key ends it.
public enum DictateLink: String, CaseIterable, Sendable {
    case start, stop, toggle, cancel, pause

    /// The schemes the app answers: its own name, and the one older builds registered.
    public static func allowedSchemes(for edition: Brand.Edition) -> Set<String> {
        [edition.altUrlScheme, edition.urlScheme]
    }

    public static var schemes: Set<String> { allowedSchemes(for: Brand.edition) }

    public static func parse(_ url: URL, edition: Brand.Edition = Brand.edition) -> DictateLink? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(), allowedSchemes(for: edition).contains(scheme)
        else { return nil }
        // hotsauce://dictate/start parses "dictate" as the host; hotsauce:///dictate/start has none.
        var parts = ((components.host ?? "") + components.path).split(separator: "/").map { $0.lowercased() }
        guard parts.first == "dictate", parts.count == 2 else { return nil }
        parts.removeFirst()
        return DictateLink(rawValue: parts[0])
    }

    /// Any other `hotsauce://` (or `hotsauce-voice://`) link, spelled with the scheme the rest of the app reads.
    public static func normalized(_ url: URL, edition: Brand.Edition = Brand.edition) -> URL {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == edition.altUrlScheme.lowercased(),
              edition.urlScheme != edition.altUrlScheme
        else { return url }
        components.scheme = edition.urlScheme
        return components.url ?? url
    }
}

extension HotkeyStateMachine {
    /// What a dictation link does now.
    public mutating func link(_ link: DictateLink) -> HotkeyAction {
        switch (link, isRecording) {
        case (.start, false), (.toggle, false):
            reset()
            startHandsFree()
            return .start
        case (.stop, true), (.toggle, true):
            reset()
            return .finish
        case (.cancel, true):
            reset()
            return .cancel
        case (.pause, true):
            return togglePause()
        default:
            return .none
        }
    }
}
