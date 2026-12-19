import Foundation

/// Where a dictation is written up (docs/PLAN-offline.md, step A2): by the Hotsauce server, or by
/// the Mac's own speech recognition when the server can't be reached.
public enum SpeechRoute: Equatable, Sendable {
    case server
    case onDevice
}

public enum SpeechRouting {
    /// A server that didn't answer is left alone this long before it's tried again (A2.1).
    public static let serverDownFor: TimeInterval = 60

    /// At the key press: the device when the member chose "On this Mac only"
    /// (docs/PLAN-dictate-models.md, R8), the Mac has no network, or the server just failed.
    public static func choose(networkUp: Bool, serverFailedAt: Date?, now: Date, keepOnMac: Bool = false) -> SpeechRoute {
        if keepOnMac { return .onDevice }
        guard networkUp else { return .onDevice }
        if let failed = serverFailedAt, now.timeIntervalSince(failed) < serverDownFor { return .onDevice }
        return .server
    }

    /// After a dictation sent to the server failed (A2.2): only one that couldn't reach it is
    /// written up on the device. A refusal (signed out, too long, the server's own error) isn't
    /// about the connection, and the device wouldn't give the member what they asked for.
    public static func fallsBackOnDevice(after error: DictationError) -> Bool {
        if case .network = error { return true }
        return false
    }

    /// A Write it out dictation the server refused as a bad request: a server older than Write it
    /// out (docs/PLAN-write-it-out.md) doesn't know the mode, so the Mac sends it again as Clean up.
    public static func retriesAsCleanUp(after error: DictationError, mode: DictationMode) -> Bool {
        guard mode == .voice, case .server(status: 400, _) = error else { return false }
        return true
    }

    /// A refusal that may mean the member just chose "On this Mac only" on the web: the Mac asks
    /// for their choices, and if so writes this one up itself instead of failing it.
    public static func mayBeKeptOnMac(after error: DictationError) -> Bool {
        if case .server(status: 403, _) = error { return true }
        return false
    }

    /// How long after key-up the stream waits for the server's text (A2.3). One that never heard
    /// "ready" is almost certainly talking to nobody: give up fast so the device takes over. (When
    /// "ready" arrives late, the stream moves its deadline to the full wait.)
    /// The full wait (docs/PLAN-dictate-stalled-server.md, S1): a server that is answering sends
    /// a short dictation back in a second or two, so 6 s plus a tenth of the recording, from 10 s
    /// to 25 s; Write it out and selected-text edits get at least 20 s, since rewriting a long
    /// selection or running the writer may take 12+ s.
    public static func finishTimeout(
        streamReady: Bool,
        mode: DictationMode = .clean,
        audioSeconds: TimeInterval = 0,
        hasSelection: Bool = false
    ) -> TimeInterval {
        guard streamReady else { return 3 }
        let wait = max(10, min(25, 6 + audioSeconds / 10))
        return (mode == .voice || hasSelection) ? max(20, wait) : wait
    }

    /// What follows a stream that gave no result (S2). A server that said "ready" and then ran
    /// out of time is stalled: sending it the whole recording again only doubles the wait, so the
    /// Mac writes it up itself. A stream that failed (an error, a dropped connection, or one that
    /// was never ready) goes to the upload, which falls back to the Mac if it can't get through.
    public static func afterStream(wasReady: Bool, timedOut: Bool) -> SpeechRoute {
        wasReady && timedOut ? .onDevice : .server
    }

    /// The upload's timeout after the stream gave up (A2.3): short when the stream never heard
    /// "ready", since the server isn't answering. It's an idle timeout, so a slow upload that is
    /// moving still finishes. Nil: no stream (a Retry).
    public static func uploadTimeout(streamReady: Bool?) -> TimeInterval {
        streamReady == false ? 10 : 90
    }

    /// How long on-device recognition may take: half a minute, or longer for a long dictation.
    public static func onDeviceTimeout(seconds: TimeInterval) -> TimeInterval {
        max(30, seconds * 1.5)
    }

    /// The on-device language (A2.7): the first of the Mac's languages that has an on-device
    /// model (`onDevice`), matched exactly, else by language (the Mac's region first, then the
    /// first in order, so it's the same every time); else US English; else none.
    public static func locale(preferred: [String], onDevice: [String], region: String?) -> String? {
        let available = onDevice.map(normal).sorted()
        for wanted in preferred.map(normal).map(scriptToRegion) {
            if let exact = available.first(where: { $0.caseInsensitiveCompare(wanted) == .orderedSame }) {
                return exact
            }
            let sameLanguage = available.filter { language($0) == language(wanted) }
            let wantedRegion = regionOf(wanted) ?? region?.uppercased()
            if let regional = sameLanguage.first(where: { regionOf($0) == wantedRegion }) { return regional }
            if let any = sameLanguage.first { return any }
        }
        return available.first { $0 == "en-US" }
    }

    private static func normal(_ id: String) -> String { id.replacingOccurrences(of: "_", with: "-") }

    private static func language(_ id: String) -> String {
        id.split(separator: "-").first.map(String.init)?.lowercased() ?? ""
    }

    private static func regionOf(_ id: String) -> String? {
        id.split(separator: "-").dropFirst().map(String.init).first { $0.count == 2 }?.uppercased()
    }

    /// Chinese names its script, not its region: Simplified is mainland, Traditional is Taiwan,
    /// unless a region is named too.
    private static func scriptToRegion(_ id: String) -> String {
        let parts = id.split(separator: "-").map(String.init)
        guard parts.first?.lowercased() == "zh", parts.count >= 2 else { return id }
        if parts.count >= 3 { return "zh-\(parts[2])" }
        switch parts[1].lowercased() {
        case "hans": return "zh-CN"
        case "hant": return "zh-TW"
        default: return id
        }
    }
}
