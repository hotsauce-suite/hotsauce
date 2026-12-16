import Testing
@testable import DictateCore

@Suite struct DictationTimingsTests {
    @Test func serverTimingsPersistStreamedFlagAndCaptureMilestones() {
        let streamed = DictationTimings.server(
            audioMs: 4_200,
            keyUpToSendMs: 40,
            roundTripMs: 320,
            serverAsrMs: 110,
            serverLlmMs: 90,
            keyUpToTextMs: 360,
            streamed: true,
            pressToFirstBufferMs: 65,
            pressToUsableAudioMs: 140
        )
        #expect(streamed["streamed"] == 1)
        #expect(streamed["audioMs"] == 4_200)
        #expect(streamed["keyUpToSendMs"] == 40)
        #expect(streamed["roundTripMs"] == 320)
        #expect(streamed["serverAsrMs"] == 110)
        #expect(streamed["serverLlmMs"] == 90)
        #expect(streamed["networkMs"] == 120)
        #expect(streamed["keyUpToTextMs"] == 360)
        #expect(streamed["pressToFirstBufferMs"] == 65)
        #expect(streamed["pressToUsableAudioMs"] == 140)

        let uploaded = DictationTimings.server(
            audioMs: 2_000,
            keyUpToSendMs: 30,
            roundTripMs: 500,
            serverAsrMs: 200,
            serverLlmMs: 0,
            keyUpToTextMs: 530,
            streamed: false
        )
        #expect(uploaded["streamed"] == 0)
        #expect(uploaded["pressToFirstBufferMs"] == nil)
        #expect(uploaded["pressToUsableAudioMs"] == nil)

        let retry = DictationTimings.server(
            audioMs: 2_000,
            keyUpToSendMs: -1,
            roundTripMs: 400,
            serverAsrMs: 150,
            serverLlmMs: 0,
            keyUpToTextMs: -1,
            streamed: nil
        )
        #expect(retry["streamed"] == nil)
    }

    @Test func onDeviceTimingsRecordModelCleanupAndCaptureMilestones() {
        let timings = DictationTimings.onDevice(
            audioMs: 3_800,
            onDeviceMs: 115,
            onDeviceModel: true,
            cleanupSkipped: true,
            cleanRoundTripMs: 0,
            serverLlmMs: 0,
            keyUpToTextMs: 120,
            pressToFirstBufferMs: 140,
            pressToUsableAudioMs: 140
        )
        #expect(timings["audioMs"] == 3_800)
        #expect(timings["onDeviceMs"] == 115)
        #expect(timings["onDeviceModel"] == 1)
        #expect(timings["cleanupSkipped"] == 1)
        #expect(timings["cleanRoundTripMs"] == 0)
        #expect(timings["serverLlmMs"] == 0)
        #expect(timings["keyUpToTextMs"] == 120)
        #expect(timings["pressToFirstBufferMs"] == 140)
        #expect(timings["pressToUsableAudioMs"] == 140)
    }
}
