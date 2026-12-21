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
        lidClosed: Bool,
        stereoReadyUIDs: Set<String> = []
    ) -> InputResolution {
        let priority = preferredUID.flatMap { $0.isEmpty ? nil : [$0] } ?? []
        return resolve(
            priorityUIDs: priority,
            available: available,
            defaultUID: defaultUID,
            lidClosed: lidClosed,
            stereoReadyUIDs: stereoReadyUIDs
        )
    }

    /// Resolves the best available microphone using an ordered priority list (`priorityUIDs`),
    /// falling back to the Mac's default policy only when no prioritized devices are configured.
    public static func resolve(
        priorityUIDs: [String],
        available: [AudioDeviceInfo],
        defaultUID: String?,
        lidClosed: Bool,
        stereoReadyUIDs: Set<String> = []
    ) -> InputResolution {
        let ordered = priorityUIDs.filter { !$0.isEmpty }
        if !ordered.isEmpty {
            for uid in ordered {
                if let picked = available.first(where: { $0.uid == uid }) {
                    return .selected(picked)
                }
            }
            // Prioritized mics are disconnected: with lid open, fall back visibly to the Mac's built-in
            // mic if present. Never silently open a Bluetooth headset mic when explicit mics were prioritized.
            if !lidClosed, let builtIn = available.first(where: { $0.transport == .builtIn }) {
                let reason = ordered.count == 1
                    ? "Saved mic disconnected — using \(builtIn.name)"
                    : "Preferred mics disconnected — using \(builtIn.name)"
                return .fallback(builtIn, reason: reason)
            }
            return .unavailable(message: pinnedUnavailableMessage)
        }
        // "Mac's default". When that default is a Bluetooth headset, opening its mic switches it
        // into call mode, which stalls every start by 1 to 3 seconds and makes music sound
        // muffled. Newer AirPods that can do stereo call mode (`stereoReadyUIDs`) are kept ready
        // by StereoCallMode and used as they are. For any other headset, dictate with a mic that
        // opens at once (the Mac's own with the lid open, else a USB mic such as a webcam) and
        // leave the headset as speakers. With no other mic, the headset is used. Picking the
        // headset in Settings still uses it (above).
        if let defaultUID, let def = available.first(where: { $0.uid == defaultUID }) {
            if def.transport == .bluetooth, !stereoReadyUIDs.contains(def.uid),
               let instant = instantMic(in: available, lidClosed: lidClosed) {
                return .selected(instant)
            }
            return .selected(def)
        }
        if let first = instantMic(in: available, lidClosed: lidClosed) ?? available.first {
            return .selected(first)
        }
        return .unavailable(message: noMicrophoneMessage)
    }

    /// A mic that starts at once, with no Bluetooth mode switch: the Mac's built-in mic while the
    /// lid is open (closed, it hears little), then a USB mic. Nil when there's neither.
    static func instantMic(in available: [AudioDeviceInfo], lidClosed: Bool) -> AudioDeviceInfo? {
        if !lidClosed, let builtIn = available.first(where: { $0.transport == .builtIn }) {
            return builtIn
        }
        return available.first(where: { $0.transport == .usb })
    }
}
