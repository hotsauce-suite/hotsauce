import Foundation
import HotsauceKit
import Observation

/// What the keyboard shows, and its side of the channel to the app.
@MainActor
@Observable
final class KeyboardModel {
    enum Phase: Equatable {
        /// The app isn't listening: the mic key opens it.
        case closed
        case ready
        case recording
        case working
    }

    private(set) var phase: Phase = .closed
    private(set) var level: Float = 0
    private(set) var message: String?
    var fullAccess = true
    var showsGlobe = true

    var insert: (String) -> Void = { _ in }
    var deleteBackward: () -> Void = {}
    var newLine: () -> Void = {}
    var space: () -> Void = {}
    var openApp: () -> Void = {}

    private let channel = Channel.shared()
    private var bell: ChannelBell?
    private var poll: Timer?
    /// The dictation this keyboard started and is waiting on.
    private var pending: String?
    private var pendingSince = Date()
    private var openingSince: Date?

    func appear() {
        message = fullAccess ? nil : "Turn on Allow Full Access for Hotsauce Dictate in Settings → General → Keyboard → Keyboards."
        poll?.invalidate()
        bell = ChannelBell(listening: ChannelBell.state) { [weak self] in
            MainActor.assumeIsolated { self?.refresh() }
        }
        // The bell can be missed while the keyboard is coming up; a slow poll covers it.
        poll = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        refresh()
    }

    func disappear() {
        if let pending, phase == .recording {
            channel?.send(.cancel, id: pending)
            ChannelBell.ring(ChannelBell.command)
        }
        // Text still being written up must not land in whatever field comes next; it is kept in
        // the app's Recent dictations.
        pending = nil
        openingSince = nil
        bell = nil
        poll?.invalidate()
        poll = nil
    }

    /// The mic key: start, or stop and write it up.
    func mic() {
        guard fullAccess, let channel else {
            message = "Turn on Allow Full Access for Hotsauce Dictate in Settings → General → Keyboard → Keyboards."
            return
        }
        switch phase {
        case .closed:
            message = "Opening Hotsauce to listen…"
            openingSince = Date()
            openApp()
        case .ready:
            pending = channel.send(.start)
            pendingSince = Date()
            ChannelBell.ring(ChannelBell.command)
            phase = .recording
            message = nil
        case .recording:
            if let pending { channel.send(.stop, id: pending) }
            pendingSince = Date()
            ChannelBell.ring(ChannelBell.command)
            phase = .working
        case .working:
            break
        }
    }

    func cancel() {
        guard let pending, let channel else { return }
        channel.send(.cancel, id: pending)
        ChannelBell.ring(ChannelBell.command)
        self.pending = nil
        phase = channel.appIsListening() ? .ready : .closed
    }

    private func refresh() {
        guard let channel else { return }
        let state = channel.state()
        level = state.level
        if let pending, let outcome = channel.takeOutcome(for: pending) {
            self.pending = nil
            if let error = outcome.error {
                message = error
            } else if let text = outcome.text, !text.isEmpty {
                insert(text)
                message = nil
            }
        }
        // Longer than the app's own 90-second wait for the server: give up on it.
        if pending != nil, phase == .working, Date().timeIntervalSince(pendingSince) > 100 {
            pending = nil
            message = "That took too long. Try again."
        }
        guard channel.appIsListening() else {
            phase = .closed
            pending = nil
            if let started = openingSince, Date().timeIntervalSince(started) > 3 {
                openingSince = nil
                message = "Open Hotsauce to start listening."
            }
            return
        }
        openingSince = nil
        // While this keyboard waits on its own dictation, it keeps its own phase.
        if pending == nil {
            phase = state.phase == .ready ? .ready : .working
        } else if state.phase == .working {
            phase = .working
        }
        if message == "Opening Hotsauce to listen…" || message == "Open Hotsauce to start listening." {
            message = nil
        }
    }
}
