import Foundation

/// View → Show Transcript (⌥⌘T) while a meeting records (docs/PLAN-live-transcript.md R9). The
/// page flips its own Notes | Transcript switch; the app only asks it to
/// (`window.hotsauceLiveTranscript`). Pure: the menu's name and key, the script and its message.
public enum LiveTranscriptBridge {
    public static let menuTitle = "Show Transcript"
    /// With Command and Option, as on the web (⇧⌘T is the browser's reopen-tab there).
    public static let keyEquivalent = "t"

    /// Runs in the page: flips the live meeting between Notes and Transcript; false when none.
    public static let toggleScript = """
    const offer = window.hotsauceLiveTranscript;
    return !!(offer && typeof offer.toggle === 'function' && offer.toggle());
    """

    public static let noMeetingMessage = "Start or open a meeting that is recording to see its live transcript."

    /// The page's answer to `toggleScript`: only a real `true` means it flipped.
    public static func toggled(_ answer: Any?) -> Bool {
        (answer as? Bool) == true
    }
}
