import Foundation

/// How an audio device connects to the Mac, anonymized for diagnostics and routing policy.
public enum AudioTransport: String, Codable, Equatable, Sendable {
    case usb
    case builtIn
    case bluetooth
    case virtual
    case other
}

/// One connected input device, resolved in a single Core Audio pass.
public struct AudioDeviceInfo: Equatable, Sendable {
    public let uid: String
    public let name: String
    public let transport: AudioTransport

    public init(uid: String, name: String, transport: AudioTransport) {
        self.uid = uid
        self.name = name
        self.transport = transport
    }
}

/// Which microphone a dictation should open, protecting an explicitly pinned mic from silent
/// Bluetooth takeover when disconnected (e.g. Logitech BRIO unplugged with lid closed and Bose
/// headphones connected as system default).
public enum InputResolution: Equatable, Sendable {
    /// The member's chosen mic (or the Mac's default when "Mac's default" is selected).
    case selected(AudioDeviceInfo)
    /// The pinned mic is unplugged; fell back visibly to a safe non-Bluetooth mic (built-in with lid open).
    case fallback(AudioDeviceInfo, reason: String)
    /// No permitted microphone can be opened (never silently switches to a Bluetooth headset).
    case unavailable(message: String)
}

public enum InputPolicy {
    public static let pinnedUnavailableMessage =
        "Your picked microphone isn’t connected. Reconnect it or pick another in Settings → This Mac."
    public static let noMicrophoneMessage = "No microphone is available."

    public static func resolve(
        preferredUID: String?,
        available: [AudioDeviceInfo],
        defaultUID: String?,
        lidClosed: Bool
    ) -> InputResolution {
        if let preferredUID, !preferredUID.isEmpty {
            if let picked = available.first(where: { $0.uid == preferredUID }) {
                return .selected(picked)
            }
            // Pinned mic is disconnected: with lid open, fall back visibly to the Mac's built-in
            // mic if present. Never silently open a Bluetooth headset mic when a non-Bluetooth mic
            // was explicitly pinned.
            if !lidClosed, let builtIn = available.first(where: { $0.transport == .builtIn }) {
                return .fallback(builtIn, reason: "Saved mic disconnected — using \(builtIn.name)")
            }
            return .unavailable(message: pinnedUnavailableMessage)
        }
        // Intentional "Mac's default": honor the system default input (even if Bluetooth).
        if let defaultUID, let def = available.first(where: { $0.uid == defaultUID }) {
            return .selected(def)
        }
        if let first = available.first {
            return .selected(first)
        }
        return .unavailable(message: noMicrophoneMessage)
    }
}
