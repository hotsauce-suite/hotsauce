/// What the key tap may swallow, decided on the tap's own thread without asking the main thread
/// (docs/PLAN-fast-shortcut.md, R3). The main thread keeps it current; a moment stale only means
/// a key is swallowed that then does nothing, or reaches the app as before.
public struct TapArming: Equatable, Sendable {
    /// A dictation is recording: Esc cancels it.
    public var recording = false
    /// The recording has become a dictation: the send key sends it (docs/PLAN-dictate-send-and-sounds.md, R8).
    public var sendReady = false
    /// A screenshot is being taken: Esc cancels it.
    public var capturing = false

    public init(recording: Bool = false, sendReady: Bool = false, capturing: Bool = false) {
        self.recording = recording
        self.sendReady = sendReady
        self.capturing = capturing
    }

    /// Esc is kept from the app while a recording or capture is under way, or while the dictation
    /// key is held (a recording is starting even if the main thread hasn't said so yet).
    public func swallowsEscape(hotkeyHeld: Bool) -> Bool {
        recording || capturing || hotkeyHeld
    }

    /// A fresh press of the member's send key ends the dictation once it has become one.
    public func sends(isSendKey: Bool, repeated: Bool) -> Bool {
        sendReady && isSendKey && !repeated
    }
}
