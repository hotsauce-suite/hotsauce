import Foundation

/// Builds the monotonic timing dictionaries persisted to `UserDefaults` (`timings`), `os.Logger`,
/// and dictation history (numbers only, never the spoken text or audio).
public enum DictationTimings {
    public static func server(
        audioMs: Int,
        keyUpToSendMs: Int,
        roundTripMs: Int,
        serverAsrMs: Int,
        serverLlmMs: Int,
        keyUpToTextMs: Int,
        streamed: Bool? = nil,
        direct: Bool? = nil,
        pressToFirstBufferMs: Int? = nil,
        pressToUsableAudioMs: Int? = nil
    ) -> [String: Int] {
        var timings: [String: Int] = [
            "audioMs": audioMs,
            "keyUpToSendMs": keyUpToSendMs,
            "roundTripMs": roundTripMs,
            "serverAsrMs": serverAsrMs,
            "serverLlmMs": serverLlmMs,
            "networkMs": roundTripMs - serverAsrMs - serverLlmMs,
            "keyUpToTextMs": keyUpToTextMs,
        ]
        if let streamed { timings["streamed"] = streamed ? 1 : 0 }
        if let direct { timings["direct"] = direct ? 1 : 0 }
        attachCapture(&timings, firstBufferMs: pressToFirstBufferMs, usableAudioMs: pressToUsableAudioMs)
        return timings
    }

    public static func onDevice(
        audioMs: Int,
        onDeviceMs: Int,
        onDeviceModel: Bool,
        cleanupSkipped: Bool,
        cleanRoundTripMs: Int,
        serverLlmMs: Int,
        keyUpToTextMs: Int,
        pressToFirstBufferMs: Int? = nil,
        pressToUsableAudioMs: Int? = nil
    ) -> [String: Int] {
        var timings: [String: Int] = [
            "audioMs": audioMs,
            "onDeviceMs": onDeviceMs,
            "onDeviceModel": onDeviceModel ? 1 : 0,
            "cleanupSkipped": cleanupSkipped ? 1 : 0,
            "cleanRoundTripMs": cleanRoundTripMs,
            "serverLlmMs": serverLlmMs,
            "keyUpToTextMs": keyUpToTextMs,
        ]
        attachCapture(&timings, firstBufferMs: pressToFirstBufferMs, usableAudioMs: pressToUsableAudioMs)
        return timings
    }

    private static func attachCapture(_ timings: inout [String: Int], firstBufferMs: Int?, usableAudioMs: Int?) {
        if let firstBufferMs { timings["pressToFirstBufferMs"] = firstBufferMs }
        if let usableAudioMs { timings["pressToUsableAudioMs"] = usableAudioMs }
    }
}
