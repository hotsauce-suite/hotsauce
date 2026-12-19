import Foundation
#if canImport(Darwin)
import Darwin

/// An exclusive, nonblocking lock on one physical shortcut, shared across both editions.
/// Keep the file in place so every process locks the same inode. Exit (including a crash)
/// closes the descriptor and frees the shortcut without a stale owner to clean up.
public final class ShortcutLease {
    private let descriptor: Int32

    public init?(name: String, directory: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Hotsauce Shortcuts", isDirectory: true)) {
        guard !name.isEmpty, !name.contains("/"), name != ".", name != ".." else { return nil }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch { return nil }
        let url = directory.appendingPathComponent(name + ".lock")
        let fd = Darwin.open(url.path, O_CREAT | O_RDWR | O_EXLOCK | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        guard fd >= 0 else { return nil }
        descriptor = fd
    }

    deinit { Darwin.close(descriptor) }
}
#endif

/// The key held to dictate. Each is a modifier, seen as `flagsChanged` events.
public enum Hotkey: String, CaseIterable, Codable, Sendable {
    case rightOption
    case rightCommand
    case fn
    case rightControl
    case rightShift

    public var title: String {
        switch self {
        case .rightOption: "Right Option (⌥)"
        case .rightCommand: "Right Command (⌘)"
        case .fn: "Fn / Globe"
        case .rightControl: "Right Control (⌃)"
        case .rightShift: "Right Shift (⇧)"
        }
    }

    /// For "Hold Right ⌥ to dictate".
    public var shortName: String {
        switch self {
        case .rightOption: "Right ⌥"
        case .rightCommand: "Right ⌘"
        case .fn: "Fn"
        case .rightControl: "Right ⌃"
        case .rightShift: "Right ⇧"
        }
    }

    /// The virtual key code macOS reports for the key (kVK_RightOption, kVK_RightCommand, kVK_Function, kVK_RightControl, kVK_RightShift).
    public var keyCode: Int64 {
        switch self {
        case .rightOption: 61
        case .rightCommand: 54
        case .fn: 63
        case .rightControl: 62
        case .rightShift: 60
        }
    }

    /// The flag bit that is set while this exact key is down. The right-hand modifiers use the
    /// device-dependent bits (NX_DEVICERALTKEYMASK, NX_DEVICERCMDKEYMASK), so holding the
    /// left-hand key too doesn't hide a release.
    public var flagMask: UInt64 {
        switch self {
        case .rightOption: 0x0000_0040
        case .rightCommand: 0x0000_0010
        case .fn: 0x0080_0000 // kCGEventFlagMaskSecondaryFn
        case .rightControl: 0x0000_2000 // NX_DEVICERCTLKEYMASK
        case .rightShift: 0x0000_0004 // NX_DEVICERSHIFTKEYMASK
        }
    }

    /// Whether a `flagsChanged` event with this key code and flags means the key went down.
    public func isDown(keyCode: Int64, flags: UInt64) -> Bool? {
        guard keyCode == self.keyCode else { return nil }
        return flags & flagMask != 0
    }
}

/// What the app should do in response to a key event.
public enum HotkeyAction: Equatable, Sendable {
    case none
    /// Start recording (and remember the frontmost app).
    case start
    /// Stop recording and send it.
    case finish
    /// Stop recording and throw it away.
    case cancel
    /// Stop recording, paste it and press Return (docs/PLAN-dictate-send-and-sounds.md, R8).
    case send
    /// Pause a hands-free dictation, releasing the microphone while keeping buffered audio
    /// (docs/PLAN-dictate-pause-resume.md, R1).
    case pause
    /// Resume a paused hands-free dictation.
    case resume
}

/// Hold to talk, double-tap for hands-free, Esc to cancel. Pure: times come in with the events,
/// so it is tested without a keyboard or a clock.
public struct HotkeyStateMachine: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case idle
        /// Key down and recording; since when.
        case holding(since: TimeInterval)
        /// A short tap just ended; a second press soon after means hands-free.
        case awaitingSecondTap(tapEndedAt: TimeInterval)
        /// Recording until the key is pressed again.
        case handsFree
        /// Hands-free dictation paused (mic released; tap key to finish, Esc to cancel, or resume).
        case paused
    }

    /// Presses shorter than this aren't dictations.
    public var minimumHold: TimeInterval = 0.3
    /// How soon the second press of a double-tap must follow the first release.
    public var doubleTapWindow: TimeInterval = 0.4
    public private(set) var state: State = .idle
    private var tapSource: Source = .primary(.rightOption)

    public enum Source: Equatable, Sendable {
        case primary(Hotkey)
        case writeOut(Hotkey)
        case mouse(Int)
    }

    public init() {}

    public var isRecording: Bool {
        switch state {
        case .holding, .handsFree, .paused: true
        case .idle, .awaitingSecondTap: false
        }
    }

    public var isHandsFree: Bool {
        switch state {
        case .handsFree, .paused: true
        case .idle, .holding, .awaitingSecondTap: false
        }
    }

    public var isPaused: Bool { state == .paused }

    /// A resumed recording is not ready until the new capture generation reports audio.
    public func canSend(announced: Bool, resuming: Bool) -> Bool {
        isRecording && announced && !isPaused && !resuming
    }

    public mutating func keyDown(at time: TimeInterval, source: Source = .primary(.rightOption)) -> HotkeyAction {
        switch state {
        case .idle:
            tapSource = source
            state = .holding(since: time)
            return .start
        case let .awaitingSecondTap(tapEndedAt):
            defer { tapSource = source }
            if source == tapSource && time - tapEndedAt <= doubleTapWindow {
                state = .handsFree
            } else {
                state = .holding(since: time)
            }
            return .start
        case .holding:
            return .none
        case .handsFree, .paused:
            state = .idle
            return .finish
        }
    }

    public mutating func keyUp(at time: TimeInterval) -> HotkeyAction {
        guard case let .holding(since) = state else { return .none }
        if time - since < minimumHold {
            state = .awaitingSecondTap(tapEndedAt: time)
            return .cancel
        }
        state = .idle
        return .finish
    }

    /// Another key pressed while the hotkey is held: a shortcut such as ⌥E, not a dictation.
    public mutating func otherKeyDown() -> HotkeyAction {
        switch state {
        case .holding:
            state = .idle
            return .cancel
        case .awaitingSecondTap:
            state = .idle
            return .none
        case .idle, .handsFree, .paused:
            return .none
        }
    }

    /// The send key: ends a recording as a send; otherwise does nothing (and the key types).
    public mutating func send() -> HotkeyAction {
        guard isRecording else { return .none }
        state = .idle
        return .send
    }

    /// Esc: cancels a recording (and the app swallows the key); otherwise does nothing.
    public mutating func escape() -> HotkeyAction {
        guard isRecording else { return .none }
        state = .idle
        return .cancel
    }

    /// Pause or resume a hands-free recording (docs/PLAN-dictate-pause-resume.md, R1).
    public mutating func togglePause() -> HotkeyAction {
        switch state {
        case .handsFree:
            state = .paused
            return .pause
        case .paused:
            state = .handsFree
            return .resume
        case .idle, .holding, .awaitingSecondTap:
            return .none
        }
    }

    /// Re-enter paused if resuming failed (e.g. mic unplugged while paused), preserving buffered audio.
    public mutating func restorePaused() {
        if state == .handsFree { state = .paused }
    }

    /// The recording ended for another reason (too long, an error): back to idle.
    public mutating func reset() {
        state = .idle
    }

    /// Straight into hands-free, as a double tap does (a dictation link, docs/PLAN-dictate-polish.md R14).
    public mutating func startHandsFree() {
        state = .handsFree
    }
}
