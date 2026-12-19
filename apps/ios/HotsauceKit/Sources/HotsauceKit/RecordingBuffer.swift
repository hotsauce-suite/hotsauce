import Foundation

/// Rolling PCM16 audio buffer (default 5 minutes at 16 kHz mono = 9.6 MB) so brief Wi-Fi/cell
/// drops while the iPhone is locked in a pocket never lose audio or abort the recording.
public final class AudioRingBuffer: @unchecked Sendable {
    public static let defaultMaxBytes = 5 * 60 * 32_000
    public static let maxFramePayloadBytes = 32_000

    private struct Chunk {
        let offset: Int
        let data: Data
        var end: Int { offset + data.count }
    }

    private let lock = NSLock()
    private let maxBytes: Int
    private var chunks: [Chunk] = []
    private var totalBuffered = 0
    private var _captured = 0
    private var _dropped = 0
    private var _confirmed = 0
    private var _sent = 0

    public init(maxBytes: Int = AudioRingBuffer.defaultMaxBytes) {
        precondition(maxBytes > 0)
        self.maxBytes = maxBytes
    }

    public var capturedBytes: Int { lock.withLock { _captured } }
    public var droppedBytes: Int { lock.withLock { _dropped } }
    public var confirmedBytes: Int { lock.withLock { _confirmed } }
    public var sentBytes: Int { lock.withLock { _sent } }
    public var hasUnsent: Bool { lock.withLock { _sent < _captured } }
    /// A socket write can be queued locally and still be lost. Only server offsets count for Stop.
    public var hasUnconfirmed: Bool { lock.withLock { _confirmed < _captured } }

    /// Appends PCM16 bytes from the microphone and evicts oldest chunks beyond `maxBytes`.
    /// Eviction never inflates `droppedBytes` while online; any actual unretained gap is computed
    /// when reconciling with the server's `resumeFrom` on reconnect.
    @discardableResult
    public func append(_ pcm: Data) -> Int {
        guard !pcm.isEmpty else { return capturedBytes }
        return lock.withLock {
            let offset = _captured
            chunks.append(Chunk(offset: offset, data: pcm))
            totalBuffered += pcm.count
            _captured += pcm.count
            while totalBuffered > maxBytes, let oldest = chunks.first {
                let overflow = totalBuffered - maxBytes
                if oldest.data.count <= overflow {
                    chunks.removeFirst()
                    totalBuffered -= oldest.data.count
                } else {
                    let trimmed = oldest.data.subdata(in: overflow..<oldest.data.count)
                    let cutEnd = oldest.offset + overflow
                    chunks[0] = Chunk(offset: cutEnd, data: trimmed)
                    totalBuffered -= overflow
                    break
                }
            }
            return _captured
        }
    }

    /// Reconciles with the server's `resumeFrom.me` count on WebSocket `ready`.
    /// If an outage outlasted `maxBytes`, records the unretained gap in `droppedBytes` and
    /// returns the earliest retained offset to replay from.
    @discardableResult
    public func markServerResume(serverBytes: Int) -> Int {
        lock.withLock {
            var localOffset = max(0, serverBytes) + _dropped
            if let earliest = chunks.first?.offset, localOffset < earliest {
                _dropped += earliest - localOffset
                localOffset = earliest
            } else if chunks.isEmpty, localOffset < _captured {
                _dropped += _captured - localOffset
                localOffset = _captured
            }
            _confirmed = localOffset
            _sent = localOffset
            if localOffset > _captured { _captured = localOffset }
            return localOffset
        }
    }

    /// Reads buffered chunks starting at `from`, split into pieces no larger than `maxChunkBytes`.
    public func read(from offset: Int, maxChunkBytes: Int = AudioRingBuffer.maxFramePayloadBytes) -> [(offset: Int, data: Data)] {
        precondition(maxChunkBytes > 0)
        return lock.withLock {
            guard offset < _captured else { return [] }
            var out: [(offset: Int, data: Data)] = []
            for chunk in chunks {
                guard chunk.end > offset else { continue }
                let start = max(chunk.offset, offset)
                let sliceStart = start - chunk.offset
                var cursor = sliceStart
                while cursor < chunk.data.count {
                    let end = min(chunk.data.count, cursor + maxChunkBytes)
                    let piece = chunk.data.subdata(in: cursor..<end)
                    out.append((offset: chunk.offset + cursor, data: piece))
                    cursor = end
                }
            }
            return out
        }
    }

    public func markSent(upTo offset: Int) {
        lock.withLock {
            if offset > _sent { _sent = offset }
        }
    }

    public func reset() {
        lock.withLock {
            chunks.removeAll()
            totalBuffered = 0
            _captured = 0
            _dropped = 0
            _confirmed = 0
            _sent = 0
        }
    }
}

/// Exponential reconnect delay for the background meeting WebSocket.
public struct ReconnectBackoff: Sendable {
    public let baseSeconds: TimeInterval
    public let maxSeconds: TimeInterval
    private var attempt = 0

    public init(baseSeconds: TimeInterval = 0.5, maxSeconds: TimeInterval = 15.0) {
        self.baseSeconds = baseSeconds
        self.maxSeconds = maxSeconds
    }

    public mutating func nextDelay() -> TimeInterval {
        let delay = min(maxSeconds, baseSeconds * pow(2.0, Double(attempt)))
        attempt = min(attempt + 1, 16)
        return delay
    }

    public mutating func reset() {
        attempt = 0
    }
}

/// Wire helpers for `/ws/meetings/:id` shared between the iOS app and unit tests.
public enum MeetingProtocol {
    public static let fatalCloseCodes: Set<Int> = [4401, 4403, 4404, 4409]

    public enum ServerEvent: Equatable, Sendable {
        case ready(resumeFromMe: Int)
        case synced(resumeFromMe: Int)
        case segment(text: String, final: Bool)
        case state(String)
        case error(String)
    }

    private struct RawMessage: Decodable {
        struct Resume: Decodable { let me: Int? }
        struct Segment: Decodable { let text: String; let final: Bool }
        let type: String
        let resumeFrom: Resume?
        let segment: Segment?
        let state: String?
        let message: String?
    }

    /// Encodes PCM16 mono bytes onto track 0 ("me").
    public static func encodeAudioFrame(_ pcm: Data) -> Data {
        var frame = Data(capacity: pcm.count + 1)
        frame.append(0)
        frame.append(pcm)
        return frame
    }

    /// Encodes `{"type":"pause"}` or `{"type":"resume"}`.
    public static func encodeControl(paused: Bool) -> String {
        paused ? #"{"type":"pause"}"# : #"{"type":"resume"}"#
    }

    /// Local changes coalesce until the authenticated writer is able to send them.
    public struct PauseControl: Sendable {
        private var sent: Bool?
        public init() {}

        public mutating func next(paused: Bool, ready: Bool) -> String? {
            guard ready else {
                sent = nil
                return nil
            }
            guard sent != paused else { return nil }
            sent = paused
            return MeetingProtocol.encodeControl(paused: paused)
        }
    }

    /// Race the pong against the deadline. Only the caller decides whether to close the socket.
    /// A missing callback must not hold the stream task open during shutdown.
    public static func boundedPing(
        timeout: Duration,
        send: (@escaping @Sendable (Bool) -> Void) -> Void
    ) async -> Bool {
        let (results, replies) = AsyncStream<Bool>.makeStream()
        let deadline = Task {
            do { try await Task.sleep(for: timeout) } catch { return }
            replies.yield(false)
        }
        defer {
            deadline.cancel()
            replies.finish()
        }
        send { ok in replies.yield(ok) }
        var iterator = results.makeAsyncIterator()
        return await iterator.next() ?? false
    }

    public static func isFatalCloseCode(_ code: Int) -> Bool {
        fatalCloseCodes.contains(code)
    }

    public static func decode(_ json: String) -> ServerEvent? {
        guard let raw = try? JSONDecoder().decode(RawMessage.self, from: Data(json.utf8)) else {
            return nil
        }
        switch raw.type {
        case "ready":
            return .ready(resumeFromMe: max(0, raw.resumeFrom?.me ?? 0))
        case "synced":
            guard let me = raw.resumeFrom?.me, me >= 0 else { return nil }
            return .synced(resumeFromMe: me)
        case "segment":
            guard let seg = raw.segment else { return nil }
            return .segment(text: seg.text, final: seg.final)
        case "state":
            guard let state = raw.state else { return nil }
            return .state(state)
        case "error":
            return .error(raw.message ?? "Server error")
        default:
            return nil
        }
    }
}
