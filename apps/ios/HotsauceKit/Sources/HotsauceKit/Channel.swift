import Foundation

/// How the keyboard and the app talk (PLAN-iphone-dictation I6). An iPhone keyboard can't use the
/// microphone, so the app listens for it: the keyboard writes a command and rings, the app records
/// and sends, then writes its state (and the text) and rings back. Both sides share the App Group's
/// defaults; the rings are Darwin notifications (`ChannelBell`). Only text and state cross, never
/// audio or the key.
public struct Channel {
    public static let appGroup = "group.work.hotsauce.app"

    /// What the keyboard asks.
    public enum Action: String, Codable, Sendable {
        case start
        case stop
        case cancel
    }

    public struct Command: Codable, Equatable, Sendable {
        public let id: String
        public let action: Action
        public let at: Date

        public init(id: String, action: Action, at: Date) {
            self.id = id
            self.action = action
            self.at = at
        }
    }

    /// What the app is doing.
    public enum Phase: String, Codable, Sendable {
        /// Not listening for the keyboard: the mic key opens the app.
        case off
        /// Ready: the mic key starts recording at once.
        case ready
        case recording
        /// Sending and writing up.
        case working
    }

    /// The outcome of one dictation, for the command that started it.
    public struct Outcome: Codable, Equatable, Sendable {
        public let id: String
        public let text: String?
        public let error: String?

        public init(id: String, text: String? = nil, error: String? = nil) {
            self.id = id
            self.text = text
            self.error = error
        }
    }

    public struct State: Codable, Equatable, Sendable {
        public var phase: Phase
        /// Microphone level 0…1 while recording, for the keyboard's meter.
        public var level: Float
        /// The app writes this at least every `heartbeatEvery` while it is listening.
        public var heartbeat: Date
        /// The newest outcome.
        public var outcome: Outcome?
        public var connected: Bool
        public var choice: CleanupChoice

        public init(phase: Phase = .off, level: Float = 0, heartbeat: Date = .distantPast, outcome: Outcome? = nil, connected: Bool = false, choice: CleanupChoice = .clean) {
            self.phase = phase
            self.level = level
            self.heartbeat = heartbeat
            self.outcome = outcome
            self.connected = connected
            self.choice = choice
        }
    }

    public static let heartbeatEvery: TimeInterval = 1
    /// A heartbeat older than this: the app was stopped or suspended.
    public static let staleAfter: TimeInterval = 4

    let defaults: UserDefaults

    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    /// The App Group's channel; nil when the group isn't there (a build without its entitlement).
    public static func shared() -> Channel? {
        UserDefaults(suiteName: appGroup).map(Channel.init(defaults:))
    }

    static let commandKey = "channel.command"
    static let stateKey = "channel.state"
    static let deliveredKey = "channel.delivered"

    // MARK: Keyboard side

    /// Asks the app for something; returns the command's id. `start` gets a new id, `stop` and
    /// `cancel` reuse the one they end.
    @discardableResult
    public func send(_ action: Action, id: String = UUID().uuidString, now: Date = Date()) -> String {
        write(Command(id: id, action: action, at: now), Self.commandKey)
        return id
    }

    /// Whether the mic key can record now, or must open the app first.
    public func appIsListening(now: Date = Date()) -> Bool {
        let state = state()
        return state.phase != .off && now.timeIntervalSince(state.heartbeat) < Self.staleAfter
    }

    /// The text (or error) for the dictation `id`, once: a keyboard that reappears never types
    /// the same text twice, and an outcome for another dictation is never taken.
    public func takeOutcome(for id: String) -> Outcome? {
        guard let outcome = state().outcome, outcome.id == id else { return nil }
        if defaults.string(forKey: Self.deliveredKey) == id { return nil }
        defaults.set(id, forKey: Self.deliveredKey)
        return outcome
    }

    // MARK: App side

    /// The keyboard's newest command, if it is newer than `handled` (the id and action the app
    /// last acted on) and not older than `maxAge` (a start from minutes ago isn't wanted now).
    public func command(after handled: Command?, now: Date = Date(), maxAge: TimeInterval = 10) -> Command? {
        guard let command: Command = read(Self.commandKey) else { return nil }
        if let handled, handled.id == command.id, handled.action == command.action { return nil }
        guard now.timeIntervalSince(command.at) <= maxAge else { return nil }
        return command
    }

    public func publish(_ state: State) {
        write(state, Self.stateKey)
    }

    // MARK: Both

    public func state() -> State {
        read(Self.stateKey) ?? State()
    }

    private func write<T: Encodable>(_ value: T, _ key: String) {
        defaults.set(try? JSONEncoder().encode(value), forKey: key)
    }

    private func read<T: Decodable>(_ key: String) -> T? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
}

#if canImport(Darwin)
import Darwin

/// The rings between the keyboard and the app: Darwin notifications, which carry no data (the
/// data is in the App Group).
public final class ChannelBell {
    public static let command = "work.hotsauce.app.command"
    public static let state = "work.hotsauce.app.state"

    private let name: String
    private let handler: () -> Void

    /// Calls `handler` on the main queue whenever `name` rings, until this is released.
    public init(listening name: String, handler: @escaping () -> Void) {
        self.name = name
        self.handler = handler
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        CFNotificationCenterAddObserver(center, Unmanaged.passUnretained(self).toOpaque(), { _, observer, _, _, _ in
            guard let observer else { return }
            let bell = Unmanaged<ChannelBell>.fromOpaque(observer).takeUnretainedValue()
            DispatchQueue.main.async { bell.handler() }
        }, name as CFString, nil, .deliverImmediately)
    }

    deinit {
        CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque())
    }

    public static func ring(_ name: String) {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name as CFString), nil, nil, true)
    }
}
#endif
