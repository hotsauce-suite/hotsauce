import Foundation

/// A webcam's own microphone, and turning the webcam on so that microphone hears
/// (docs/PLAN-webcam-mic-wake.md).
///
/// Some webcams (the Insta360 Link series, in their privacy mode) keep their microphone muted while
/// the camera sleeps, and opening only the microphone doesn't wake them: a dictation hears nothing
/// until some app turns the camera on. When a dictation's mic stays silent and it belongs to a
/// webcam, the recorder turns that webcam's camera on for the rest of the dictation (no picture is
/// kept), and remembers the mic so the next dictation wakes it at once.
public enum WebcamMic {
    /// A camera connected to the Mac, by its capture device id and name.
    public struct Camera: Equatable, Sendable {
        public let id: String
        public let name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    /// How long a dictation waits for sound from a webcam's mic that is already streaming digital
    /// silence before turning its camera on. A dead stream (no buffers yet) waits until
    /// `noAudioAfter` so a mic that is merely slow to start isn't mistaken for a sleeping webcam.
    public static let wakeAfter: TimeInterval = 1.2
    /// How long the camera gets to wake (a gimbal turning up takes a moment) before the dictation
    /// says the mic still gives nothing.
    public static let wakeGrace: TimeInterval = 4
    /// How long "no audio" waits while macOS's Camera permission prompt is on screen.
    public static let permissionGrace: TimeInterval = 60
    /// Mics that needed their camera turned on, by Core Audio UID.
    public static let key = "wakeCameraMics"
    /// Enough for every webcam one Mac will plausibly see.
    static let rememberedLimit = 10

    public static let wakingHint = "Waking your webcam’s mic…"
    public static let blockedHint = "Webcam mic is asleep: allow Camera for Hotsauce in System Settings"

    /// Words that only say what kind of device it is, dropped before names are compared, so
    /// "Insta360 Link 2 Microphone" and "Insta360 Link 2 Camera" are the same box.
    static let kindWords: Set<String> = [
        "microphone", "mic", "audio", "camera", "webcam", "video", "input", "device",
    ]
    /// Generic hardware labels that never identify a specific webcam on their own (e.g.
    /// "USB Audio Device" vs "USB Video Device", or "HD Webcam").
    static let genericWords: Set<String> = [
        "usb", "pnp", "hd", "uhd", "4k", "external", "generic", "built", "in", "default", "system",
    ]

    /// The camera in the same box as this microphone, matched by name; nil when there is none.
    ///
    /// Only for a microphone connected by USB or something like it: never the Mac's own microphone
    /// (beside the FaceTime camera), a Bluetooth headset or a virtual device. Virtual cameras
    /// ("Insta360 Virtual Camera", OBS) are never picked. An exact name wins over a longer one.
    public static func camera(forMic micName: String, transport: AudioTransport, cameras: [Camera]) -> Camera? {
        let matches = candidates(forMic: micName, transport: transport, cameras: cameras)
        return matches.count == 1 ? matches[0] : nil
    }

    /// A shared capture device ID is stronger than a name. With separate IDs, two matching
    /// cameras require a choice, even for a mic whose wake-up was remembered on a previous take.
    public static func candidates(
        forMic micName: String, uid: String? = nil, transport: AudioTransport, cameras: [Camera]
    ) -> [Camera] {
        guard transport == .usb || transport == .other else { return [] }
        var seen = Set<String>()
        let real = cameras.filter {
            !$0.id.isEmpty && !words($0.name, keepKind: true).contains("virtual") && seen.insert($0.id).inserted
        }.sorted { $0.id < $1.id }
        if let uid, let sameDevice = real.first(where: { $0.id == uid }) { return [sameDevice] }
        let mic = words(micName)
        guard hasDistinctiveWord(mic) else { return [] }
        let exact = real.filter { words($0.name) == mic }
        if !exact.isEmpty { return exact }
        // "Insta360 Link 2" and "Insta360 Link 2 Pro": the same model family, one name longer.
        return real.filter { camera in
            let name = words(camera.name)
            guard hasDistinctiveWord(name) else { return false }
            let (short, long) = name.count < mic.count ? (name, mic) : (mic, name)
            return short.count >= 2 && hasDistinctiveWord(short) && Array(long.prefix(short.count)) == short
        }
    }

    /// Whether a silent webcam mic should turn its camera on now.
    ///
    /// At the early check (`atNoAudioTimeout == false`), only wake when the mic is already
    /// streaming digital silence (zeros): that is a muted/sleeping webcam, not a slow-to-start mic.
    /// At `noAudioAfter` (`atNoAudioTimeout == true`), also wake a dead stream whose session is
    /// armed (`sessionArmed`), in case the webcam holds audio buffers back until video starts.
    public static func shouldWake(
        sessionArmed: Bool,
        heardBuffer: Bool,
        heardUsable: Bool,
        atNoAudioTimeout: Bool
    ) -> Bool {
        guard sessionArmed, !heardUsable else { return false }
        return heardBuffer || atNoAudioTimeout
    }

    /// True while the camera is still within its wake or permission grace window.
    public static func isWaking(now: TimeInterval, wakeUntil: TimeInterval?) -> Bool {
        guard let wakeUntil else { return false }
        return now < wakeUntil - 0.05
    }

    /// When waking the camera fails (e.g. unplugged or permission denied), only fire "no audio"
    /// immediately if the normal `noAudioAfter` window has already elapsed; otherwise let the
    /// normal timer handle it so a working mic isn't prematurely flagged.
    public static func shouldReportAfterWakeFailure(
        now: TimeInterval,
        takeStart: TimeInterval,
        noAudioAfter: TimeInterval
    ) -> Bool {
        now >= takeStart + noAudioAfter
    }

    /// The name in lowercase words, without punctuation and (unless `keepKind`) the kind words.
    static func words(_ name: String, keepKind: Bool = false) -> [String] {
        name.lowercased()
            .split { !$0.isLetter && !$0.isNumber }
            .map(String.init)
            .filter { keepKind || !kindWords.contains($0) }
    }

    private static func hasDistinctiveWord(_ words: [String]) -> Bool {
        words.contains { !genericWords.contains($0) }
    }

    /// Whether this mic needed its camera turned on before.
    public static func needsWake(_ uid: String, in defaults: UserDefaults = .standard) -> Bool {
        remembered(in: defaults).contains(uid)
    }

    /// Remembers that this mic only hears with its camera on, newest last.
    public static func remember(_ uid: String, in defaults: UserDefaults = .standard) {
        var uids = remembered(in: defaults).filter { $0 != uid }
        uids.append(uid)
        defaults.set(Array(uids.suffix(rememberedLimit)), forKey: key)
    }

    static func remembered(in defaults: UserDefaults) -> [String] {
        defaults.stringArray(forKey: key) ?? []
    }
}
