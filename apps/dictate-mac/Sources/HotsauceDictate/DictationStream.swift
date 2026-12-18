import DictateCore
import Foundation

/// One dictation streamed to `/ws/dictation` while the member speaks. Anything going wrong makes
/// `finish()` return nil, and the controller uploads the whole recording instead, so streaming
/// can only make a dictation faster, never lose one.
final class DictationStream: @unchecked Sendable {
    private let task: URLSessionWebSocketTask
    private let queue = DispatchQueue(label: "dev.hotsauce.dictate.stream")
    private var failed = false
    /// The server said "ready": something is listening (on `queue`).
    private var ready = false
    /// Which deadline is current: a late "ready" replaces the short one with the full one.
    private var deadline = 0
    /// The deadline passed with no answer (on `queue`): a server that's stalled, not one that
    /// failed (docs/PLAN-dictate-stalled-server.md, S2).
    private var ranOutOfTime = false
    /// Audio sent so far, in samples (on `queue`): a longer dictation gets a longer wait (S1).
    private var samplesSent = 0
    private var mode: DictationMode
    private var hasSelection = false

    /// Whether the server ever said "ready" (A2.3: a stream that didn't means a server that isn't
    /// answering, so the upload after it gets a short timeout).
    var wasReady: Bool { queue.sync { ready } }
    /// Whether the server said "ready" but sent no result in time (S2).
    var timedOut: Bool { queue.sync { ranOutOfTime } }
    private var result: DictationResult?
    private var waiter: CheckedContinuation<DictationResult?, Never>?
    private let onPartial: (@Sendable (String, String) -> Void)?

    init?(
        server: URL,
        token: String,
        mode: DictationMode,
        appName: String?,
        appBundle: String?,
        live: Bool = false,
        onPartial: (@Sendable (String, String) -> Void)? = nil
    ) {
        guard let url = StreamProtocol.url(for: server) else { return nil }
        self.mode = mode
        self.onPartial = onPartial
        task = URLSession.shared.webSocketTask(with: url)
        task.maximumMessageSize = 1 << 20
        task.resume()
        task.send(.string(StreamProtocol.start(token: token, mode: mode, appName: appName, appBundle: appBundle, live: live))) { [weak self] error in
            if error != nil { self?.fail() }
        }
        receive()
    }

    /// Audio as it is converted (any thread); sent in order.
    func send(_ samples: [Int16]) {
        guard !samples.isEmpty else { return }
        let frame = StreamProtocol.frame(samples)
        queue.async { [weak self] in
            guard let self, !self.failed else { return }
            self.samplesSent += samples.count
            self.task.send(.data(frame)) { [weak self] error in
                if error != nil { self?.fail() }
            }
        }
    }

    func pause() {
        queue.async { [weak self] in
            guard let self, !self.failed, self.waiter == nil else { return }
            self.task.send(.string(StreamProtocol.pause)) { [weak self] error in
                if error != nil { self?.fail() }
            }
        }
    }

    func resume() {
        queue.async { [weak self] in
            guard let self, !self.failed, self.waiter == nil else { return }
            self.task.send(.string(StreamProtocol.resume)) { [weak self] error in
                if error != nil { self?.fail() }
            }
        }
    }

    /// The server's result, or nil to fall back to the upload. Waits at most `timeout`; by
    /// default 10 to 25 seconds by the dictation's length (S1), or 3 when the server never said
    /// "ready" (docs/PLAN-offline.md, A2.3).
    func finish(mode finalMode: DictationMode? = nil, selectedText: String? = nil, timeout: TimeInterval? = nil) async -> DictationResult? {
        await withCheckedContinuation { continuation in
            queue.async { [weak self] in
                guard let self else { return continuation.resume(returning: nil) }
                if self.failed || self.result != nil {
                    continuation.resume(returning: self.result)
                    return
                }
                let changed = finalMode != nil && finalMode != self.mode
                if let finalMode { self.mode = finalMode }
                self.hasSelection = selectedText != nil
                self.waiter = continuation
                let message = StreamProtocol.finish(
                    mode: changed ? finalMode : nil,
                    selectedText: selectedText
                )
                self.task.send(.string(message)) { [weak self] error in
                    if error != nil { self?.fail() }
                }
                self.arm(timeout ?? self.fullWait(ready: self.ready))
            }
        }
    }

    func cancel() {
        queue.async { [weak self] in
            guard let self else { return }
            self.failed = true
            self.task.send(.string(StreamProtocol.cancel)) { _ in }
            self.task.cancel(with: .normalClosure, reason: nil)
            self.resolve(nil)
        }
    }

    private func receive() {
        task.receive { [weak self] message in
            guard let self else { return }
            switch message {
            case let .success(.string(text)):
                switch StreamProtocol.parse(text) {
                case let .result(result):
                    self.queue.async {
                        self.result = result
                        self.resolve(result)
                    }
                    return
                case .error:
                    self.fail()
                    return
                case .ready:
                    self.queue.async {
                        // Too late: the 3 s deadline already gave up on this stream (S3).
                        guard !self.ranOutOfTime else { return }
                        self.ready = true
                        // Key-up came first and armed the short deadline: give it the full one.
                        if self.waiter != nil { self.arm(self.fullWait(ready: true)) }
                    }
                case let .partial(committed, interim):
                    self.onPartial?(committed, interim)
                case .unknown:
                    break
                }
                self.receive()
            case .success:
                self.receive()
            case .failure:
                self.fail()
            }
        }
    }

    private func fail() {
        queue.async { [weak self] in
            guard let self, self.result == nil else { return }
            self.failed = true
            self.task.cancel(with: .goingAway, reason: nil)
            self.resolve(nil)
        }
    }

    /// On `queue`: how long to wait after key-up for the server's text (S1).
    private func fullWait(ready: Bool) -> TimeInterval {
        SpeechRouting.finishTimeout(
            streamReady: ready,
            mode: mode,
            audioSeconds: Double(samplesSent) / 16_000,
            hasSelection: hasSelection
        )
    }

    /// On `queue`: fails the stream after `seconds` unless a later deadline replaces this one.
    private func arm(_ seconds: TimeInterval) {
        deadline += 1
        let mine = deadline
        queue.asyncAfter(deadline: .now() + seconds) { [weak self] in
            guard let self, self.deadline == mine, self.result == nil, !self.failed else { return }
            self.ranOutOfTime = true
            self.fail()
        }
    }

    /// On `queue`.
    private func resolve(_ value: DictationResult?) {
        waiter?.resume(returning: value)
        waiter = nil
    }
}
