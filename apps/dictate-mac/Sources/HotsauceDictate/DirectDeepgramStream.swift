import DictateCore
import Foundation

/// Streams 16 kHz mono PCM16 directly from the Mac to Deepgram's nearest edge using a short-lived
/// server-minted JWT (`POST /api/dictation/direct-token`), bypassing the Hotsauce server for audio.
/// Anything going wrong makes `finish()` return nil so the controller falls back cleanly.
final class DirectDeepgramStream: @unchecked Sendable {
    struct Outcome: Sendable {
        let text: String
        let asrMs: Int
    }

    private let task: URLSessionWebSocketTask
    private let queue = DispatchQueue(label: "dev.hotsauce.dictate.direct-stream")
    private var failed = false
    private var closed = false
    private var finishing = false
    private var flushSent = false
    private var closeSent = false
    private var finalized = false
    private var finalizedOutcome: Outcome?
    private var finishStartedAt: TimeInterval = 0
    private var lastAudioAt: TimeInterval = ProcessInfo.processInfo.systemUptime
    private var keepAliveTimer: DispatchSourceTimer?
    private var finals: [(start: Double, text: String)] = []
    private var interim = ""
    private var lastPartial: (String, String)?
    private var waiter: CheckedContinuation<Outcome?, Never>?
    private let onPartial: (@Sendable (String, String) -> Void)?
    private let onCommitted: (@Sendable (String) -> Void)?

    init?(
        grant: DirectSpeechGrant,
        language: String? = nil,
        onPartial: (@Sendable (String, String) -> Void)? = nil,
        onCommitted: (@Sendable (String) -> Void)? = nil
    ) {
        guard let url = DirectDeepgram.listenURL(grant: grant, language: language) else { return nil }
        self.onPartial = onPartial
        self.onCommitted = onCommitted
        var request = URLRequest(url: url)
        request.setValue("Bearer \(grant.token)", forHTTPHeaderField: "Authorization")
        task = URLSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = 1 << 20
        task.resume()
        startKeepAlive()
        receive()
    }

    func send(_ samples: [Int16]) {
        guard !samples.isEmpty else { return }
        let frame = StreamProtocol.frame(samples)
        queue.async { [weak self] in
            guard let self, !self.failed, !self.closed, !self.finishing else { return }
            self.lastAudioAt = ProcessInfo.processInfo.systemUptime
            self.task.send(.data(frame)) { [weak self] error in
                if error != nil { self?.fail() }
            }
        }
    }

    /// Sends `Finalize` immediately on key-up (before WAV encoding or Task scheduling) so Deepgram
    /// flushes any buffered audio and replies with `from_finalize: true` without waiting for EOF.
    func flush() {
        queue.async { [weak self] in
            guard let self, !self.failed, !self.closed, !self.flushSent else { return }
            self.finishing = true
            self.flushSent = true
            self.finishStartedAt = ProcessInfo.processInfo.systemUptime
            self.stopKeepAlive()
            self.sendFinalize()
        }
    }

    /// Waits up to `timeout` (default 3 s) for Deepgram's finalized words.
    func finish(timeout: TimeInterval = 3.0) async -> Outcome? {
        await withCheckedContinuation { continuation in
            queue.async { [weak self] in
                guard let self else { return continuation.resume(returning: nil) }
                if let outcome = self.finalizedOutcome {
                    continuation.resume(returning: outcome)
                    return
                }
                if self.failed {
                    continuation.resume(returning: nil)
                    return
                }
                if self.closed {
                    // Socket closed before finalize/metadata arrived — treat as error so caller falls back.
                    continuation.resume(returning: nil)
                    return
                }
                self.finishing = true
                self.stopKeepAlive()
                if self.finishStartedAt == 0 {
                    self.finishStartedAt = ProcessInfo.processInfo.systemUptime
                }
                self.waiter = continuation
                if !self.flushSent {
                    self.flushSent = true
                    self.sendFinalize()
                }
                self.queue.asyncAfter(deadline: .now() + timeout) { [weak self] in
                    guard let self, self.waiter != nil else { return }
                    let text = DirectDeepgram.assembleTranscript(self.finals)
                    if !text.isEmpty {
                        let asrMs = max(0, Int((ProcessInfo.processInfo.systemUptime - self.finishStartedAt) * 1000))
                        self.task.cancel(with: .normalClosure, reason: nil)
                        self.resolve(Outcome(text: text, asrMs: asrMs))
                    } else {
                        self.fail()
                    }
                }
            }
        }
    }

    func cancel() {
        queue.async { [weak self] in
            guard let self else { return }
            self.failed = true
            self.stopKeepAlive()
            self.task.cancel(with: .normalClosure, reason: nil)
            self.resolve(nil)
        }
    }

    private func sendFinalize() {
        task.send(.string(DirectDeepgram.finalizeMessage)) { [weak self] error in
            if error != nil { self?.fail() }
        }
        // Safety net: if Deepgram doesn't send `from_finalize: true` within 1.2 s (e.g. zero new
        // audio frames), send `CloseStream` so Deepgram flushes and emits `Metadata`.
        queue.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let self, !self.failed, !self.closed, !self.finalized, !self.closeSent else { return }
            self.closeSent = true
            self.task.send(.string(DirectDeepgram.closeStreamMessage)) { [weak self] error in
                if error != nil { self?.fail() }
            }
        }
    }

    private func completeFinalized() {
        guard !finalized else { return }
        finalized = true
        closed = true
        stopKeepAlive()
        let asrMs = finishStartedAt > 0
            ? max(0, Int((ProcessInfo.processInfo.systemUptime - finishStartedAt) * 1000))
            : 0
        let assembled = DirectDeepgram.assembleTranscript(finals)
        let outcome = Outcome(text: assembled, asrMs: asrMs)
        finalizedOutcome = outcome
        resolve(outcome)
        // Tear down politely in the background after the caller already has the text.
        if !closeSent {
            closeSent = true
            let task = self.task
            task.send(.string(DirectDeepgram.closeStreamMessage)) { _ in
                task.cancel(with: .normalClosure, reason: nil)
            }
        } else {
            task.cancel(with: .normalClosure, reason: nil)
        }
    }

    private func startKeepAlive() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { [weak self] in
            guard let self, !self.failed, !self.closed, !self.finishing else { return }
            if ProcessInfo.processInfo.systemUptime - self.lastAudioAt >= 4.5 {
                self.task.send(.string(DirectDeepgram.keepAliveMessage)) { [weak self] error in
                    if error != nil { self?.fail() }
                }
            }
        }
        keepAliveTimer = timer
        timer.resume()
    }

    private func stopKeepAlive() {
        keepAliveTimer?.cancel()
        keepAliveTimer = nil
    }

    private func receive() {
        task.receive { [weak self] message in
            guard let self else { return }
            switch message {
            case let .success(.string(text)):
                let event = DirectDeepgram.parseMessage(text)
                switch event {
                case let .segment(seg, start, isFinal, fromFinalize):
                    self.queue.async {
                        if isFinal || fromFinalize {
                            self.finals.append((start: start, text: seg))
                            self.interim = ""
                        } else {
                            self.interim = seg
                        }
                        if self.finishing, fromFinalize {
                            self.completeFinalized()
                            return
                        }
                        if isFinal, !self.finishing, let onCommitted = self.onCommitted {
                            onCommitted(DirectDeepgram.assembleTranscript(self.finals))
                        }
                        if let onPartial = self.onPartial, !self.finishing {
                            let committed = DirectDeepgram.assembleTranscript(self.finals)
                            let next = (committed, self.interim)
                            if self.lastPartial?.0 != next.0 || self.lastPartial?.1 != next.1 {
                                self.lastPartial = next
                                onPartial(committed, self.interim)
                            }
                        }
                    }
                    self.receive()
                case .finalizeEmpty:
                    self.queue.async {
                        if self.finishing {
                            self.completeFinalized()
                        }
                    }
                    self.receive()
                case .metadata:
                    self.queue.async {
                        if self.finishing {
                            self.completeFinalized()
                        }
                    }
                case .other:
                    self.receive()
                }
            case .success:
                self.receive()
            case .failure:
                self.queue.async {
                    self.closed = true
                    self.stopKeepAlive()
                    if self.finishing, self.finalized {
                        let asrMs = self.finishStartedAt > 0
                            ? max(0, Int((ProcessInfo.processInfo.systemUptime - self.finishStartedAt) * 1000))
                            : 0
                        let assembled = DirectDeepgram.assembleTranscript(self.finals)
                        self.resolve(Outcome(text: assembled, asrMs: asrMs))
                    } else if !self.finalized {
                        // Mid-dictation drop, 401/403 handshake rejection, or abrupt disconnect before
                        // Finalize/Metadata: fail so the controller clears the grant and falls back cleanly.
                        self.failed = true
                        self.resolve(nil)
                    }
                }
            }
        }
    }

    private func fail() {
        queue.async { [weak self] in
            guard let self, !self.finalized else { return }
            self.failed = true
            self.stopKeepAlive()
            self.task.cancel(with: .goingAway, reason: nil)
            self.resolve(nil)
        }
    }

    private func resolve(_ value: Outcome?) {
        waiter?.resume(returning: value)
        waiter = nil
    }
}
