import Foundation

/// The app icon a member picked (docs/PLAN-app-icon.md I6). The page posts
/// `hotsauceAppIcon.postMessage({icon: "<look>"})` on every load and on every pick (it works out
/// Seasonal itself); the app draws that look on its Dock icon and keeps it for the next launch.
/// Pure: the message, the colours and the saved value, tested without AppKit.
public enum AppIconBridge {
    public static let handlerName = "hotsauceAppIcon"
    public static let defaultsKey = "appIconLook"

    /// The looks, with the colours of apps/web/scripts/render-app-icons.mjs.
    public enum Look: String, CaseIterable, Sendable {
        case standard, warm, dark, spruce, plain, autumn, winter

        /// The tile, the glow rising from below (colour, opacity) and the bottle's outline.
        public struct Palette: Equatable, Sendable {
            public let tile: UInt32
            public let glow: (color: UInt32, alpha: Double)?
            /// A lighter circle behind the bottle (Spruce).
            public let ring: UInt32?
            public let outline: UInt32
            public let snow: Bool

            public static func == (a: Palette, b: Palette) -> Bool {
                a.tile == b.tile && a.glow?.color == b.glow?.color && a.glow?.alpha == b.glow?.alpha
                    && a.ring == b.ring && a.outline == b.outline && a.snow == b.snow
            }
        }

        /// Standard in the Mac app is the dark tile its bundle icon already shows.
        public var palette: Palette {
            switch self {
            case .standard, .dark:
                Palette(tile: 0x16262D, glow: (0xA94E26, 0.55), ring: nil, outline: 0x0B1418, snow: false)
            case .warm: Palette(tile: 0xFFF4E2, glow: (0xF3A061, 0.9), ring: nil, outline: 0x16262D, snow: false)
            case .spruce: Palette(tile: 0x1F4D3A, glow: nil, ring: 0x2C6A50, outline: 0x0B1418, snow: false)
            case .plain: Palette(tile: 0xFFF4E2, glow: nil, ring: nil, outline: 0x16262D, snow: false)
            case .autumn: Palette(tile: 0xE2A740, glow: (0xA94E26, 0.5), ring: nil, outline: 0x16262D, snow: false)
            case .winter:
                Palette(tile: 0x16262D, glow: (0xA94E26, 0.55), ring: nil, outline: 0x0B1418, snow: true)
            }
        }
    }

    /// The page's `{icon: "<look>"}`; nil for anything else.
    public static func parse(_ body: Any?) -> Look? {
        guard let dict = body as? [String: Any], let raw = dict["icon"] as? String else { return nil }
        return Look(rawValue: raw)
    }

    /// The look kept from the last launch; Standard when there is none or it is unknown.
    public static func saved(_ defaults: UserDefaults = .standard) -> Look {
        defaults.string(forKey: defaultsKey).flatMap(Look.init(rawValue:)) ?? .standard
    }

    public static func save(_ look: Look, _ defaults: UserDefaults = .standard) {
        if look == .standard { defaults.removeObject(forKey: defaultsKey) } else { defaults.set(look.rawValue, forKey: defaultsKey) }
    }
}
