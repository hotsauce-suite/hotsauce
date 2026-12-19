import Foundation
import Testing
@testable import HotsauceKit

@Suite struct RecordingBufferTests {
    @Test func ringBufferAppendsReplaysAndTracksUnsent() {
        let ring = AudioRingBuffer(maxBytes: 100)
        let a = Data(repeating: 1, count: 30)
        let b = Data(repeating: 2, count: 40)
        #expect(ring.append(a) == 30)
        #expect(ring.append(b) == 70)
        #expect(ring.hasUnsent)

        let resumeAt = ring.markServerResume(serverBytes: 20)
        #expect(resumeAt == 20)
        let replay = ring.read(from: resumeAt, maxChunkBytes: 25)
        let joined = replay.reduce(Data()) { $0 + $1.data }
        #expect(joined.count == 50)
        #expect(joined.prefix(10) == Data(repeating: 1, count: 10))
        #expect(joined.suffix(40) == Data(repeating: 2, count: 40))
        #expect(replay.allSatisfy { $0.data.count <= 25 })

        ring.markSent(upTo: 70)
        #expect(!ring.hasUnsent)
    }

    @Test func ringBufferTracksDroppedGapOnlyWhenOutageExceedsWindow() {
        let ring = AudioRingBuffer(maxBytes: 50)
        ring.append(Data(repeating: 1, count: 30))
        ring.append(Data(repeating: 2, count: 30))
        ring.append(Data(repeating: 3, count: 20))
        // Total captured = 80, retained = last 50 bytes (offsets 30..<80).
        // Server received 0 bytes before reconnecting, so 30 bytes were unretained.
        #expect(ring.capturedBytes == 80)
        #expect(ring.droppedBytes == 0)

        let resumeAt = ring.markServerResume(serverBytes: 0)
        #expect(resumeAt == 30)
        #expect(ring.droppedBytes == 30)
        let replay = ring.read(from: resumeAt)
        let joined = replay.reduce(Data()) { $0 + $1.data }
        #expect(joined == Data(repeating: 2, count: 30) + Data(repeating: 3, count: 20))
    }

    @Test func longOnlineRecordingPastRingWindowReplaysOfflineAudioCleanly() {
        let ring = AudioRingBuffer(maxBytes: 50)
        // Simulate 120 bytes streamed cleanly online (past the 50-byte window).
        ring.append(Data(repeating: 1, count: 60))
        ring.markSent(upTo: 60)
        ring.append(Data(repeating: 2, count: 60))
        ring.markSent(upTo: 120)
        // Now network drops and 25 new bytes are captured locally.
        ring.append(Data(repeating: 3, count: 25))
        #expect(ring.capturedBytes == 145)
        #expect(ring.droppedBytes == 0)

        // Server confirms it already holds all 120 online bytes.
        let resumeAt = ring.markServerResume(serverBytes: 120)
        #expect(resumeAt == 120)
        #expect(ring.droppedBytes == 0)
        let replay = ring.read(from: resumeAt)
        let joined = replay.reduce(Data()) { $0 + $1.data }
        #expect(joined == Data(repeating: 3, count: 25))
    }

    @Test func stopRequiresAcknowledgementAndRetryReplaysOnlyTheMissingTail() {
        let ring = AudioRingBuffer()
        ring.append(Data(repeating: 1, count: 32_000))
        ring.markServerResume(serverBytes: 32_000)
        ring.append(Data(repeating: 2, count: 32_000))
        #expect(ring.hasUnconfirmed)
        ring.markSent(upTo: 64_000)
        #expect(!ring.hasUnsent)
        #expect(ring.hasUnconfirmed)
        let retry = ring.markServerResume(serverBytes: 40_000)
        #expect(ring.read(from: retry).first?.data == Data(repeating: 2, count: 24_000))
        ring.markSent(upTo: 64_000)
        #expect(ring.hasUnconfirmed)
        let ack = MeetingProtocol.decode(#"{"type":"synced","resumeFrom":{"me":64000}}"#)
        guard case let .synced(count) = ack else {
            Issue.record("Missing audio acknowledgement")
            return
        }
        ring.markServerResume(serverBytes: count)
        #expect(!ring.hasUnconfirmed)
        #expect(MeetingProtocol.decode(#"{"type":"synced"}"#) == nil)
    }

    @Test func pingCompletesOnPongOrTimeoutEvenIfTheCallbackNeverRuns() async {
        let fast = await MeetingProtocol.boundedPing(timeout: .seconds(1)) { reply in reply(true) }
        #expect(fast)
        let slow = await MeetingProtocol.boundedPing(timeout: .seconds(1)) { reply in
            Task {
                try? await Task.sleep(for: .milliseconds(5))
                reply(true)
            }
        }
        #expect(slow)
        let missing = await MeetingProtocol.boundedPing(timeout: .milliseconds(5)) { _ in }
        #expect(!missing)

        let pending = Task {
            await MeetingProtocol.boundedPing(timeout: .seconds(20)) { _ in }
        }
        pending.cancel()
        let cancelled = await pending.value
        #expect(!cancelled)
    }

    @Test func pauseThenResumeBeforeReadySendsOnlyLatestStateAfterEachHandshake() {
        var control = MeetingProtocol.PauseControl()
        for _ in 0..<2 {
            let pause = control.next(paused: true, ready: false)
            let resume = control.next(paused: false, ready: false)
            let onReady = control.next(paused: false, ready: true)
            let duplicate = control.next(paused: false, ready: true)
            #expect(pause == nil)
            #expect(resume == nil)
            #expect(onReady == #"{"type":"resume"}"#)
            #expect(duplicate == nil)
        }
    }

    @Test func reconnectBackoffGrowsAndResets() {
        var backoff = ReconnectBackoff(baseSeconds: 0.5, maxSeconds: 4.0)
        #expect(abs(backoff.nextDelay() - 0.5) < 0.001)
        #expect(abs(backoff.nextDelay() - 1.0) < 0.001)
        #expect(abs(backoff.nextDelay() - 2.0) < 0.001)
        #expect(abs(backoff.nextDelay() - 4.0) < 0.001)
        #expect(abs(backoff.nextDelay() - 4.0) < 0.001)
        backoff.reset()
        #expect(abs(backoff.nextDelay() - 0.5) < 0.001)
    }

    @Test func meetingProtocolEncodeDecode() {
        let frame = MeetingProtocol.encodeAudioFrame(Data([0x10, 0x20]))
        #expect(frame == Data([0x00, 0x10, 0x20]))
        #expect(MeetingProtocol.encodeControl(paused: true) == #"{"type":"pause"}"#)
        #expect(MeetingProtocol.encodeControl(paused: false) == #"{"type":"resume"}"#)
        #expect(MeetingProtocol.isFatalCloseCode(4401))
        #expect(MeetingProtocol.isFatalCloseCode(4409))
        #expect(!MeetingProtocol.isFatalCloseCode(1006))

        #expect(
            MeetingProtocol.decode(#"{"type":"ready","sessionId":"s1","resumeFrom":{"me":6400,"them":0}}"#)
                == .ready(resumeFromMe: 6400)
        )
        #expect(
            MeetingProtocol.decode(#"{"type":"segment","segment":{"text":"hello world","final":true}}"#)
                == .segment(text: "hello world", final: true)
        )
        #expect(
            MeetingProtocol.decode(#"{"type":"state","state":"paused"}"#)
                == .state("paused")
        )
        #expect(
            MeetingProtocol.decode(#"{"type":"error","message":"oops"}"#)
                == .error("oops")
        )
    }
}
