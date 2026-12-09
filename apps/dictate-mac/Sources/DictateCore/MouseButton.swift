import Foundation

/// A mouse side button as the dictation key (docs/PLAN-dictate-polish.md, R15): hold to talk,
/// double-click for hands-free, as with the key. The picked button no longer goes Back or Forward.
public enum MouseButton: String, CaseIterable, Sendable {
    case off, back, forward

    public static let key = "dictateMouseButton"

    /// The button number macOS gives the side buttons (0 is the left button, 2 the middle one).
    public var buttonNumber: Int64? {
        switch self {
        case .off: nil
        case .back: 3
        case .forward: 4
        }
    }

    public func matches(buttonNumber: Int64) -> Bool {
        self.buttonNumber == buttonNumber
    }

    public static func saved(_ defaults: UserDefaults = .standard) -> MouseButton {
        defaults.string(forKey: key).flatMap(MouseButton.init(rawValue:)) ?? .off
    }

    public static func save(_ button: MouseButton, in defaults: UserDefaults = .standard) {
        defaults.set(button.rawValue, forKey: key)
    }
}
