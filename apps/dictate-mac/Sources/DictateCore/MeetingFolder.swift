import Foundation

/// File → Move to Folder… (⌘⇧M) for an open meeting note (docs/PLAN-meeting-folders.md R11). The
/// page shows the folder menu; the app only asks it to (`window.hotsauceMeetingFolder`).
/// Pure: the menu's name and key, the script and its message, tested without a page.
public enum MeetingFolder {
    public static let menuTitle = "Move to Folder…"
    /// With Command and Shift.
    public static let keyEquivalent = "M"

    /// Runs in the page: opens the open meeting note's folder menu; false when none is open.
    public static let openScript = """
    const offer = window.hotsauceMeetingFolder;
    return !!(offer && typeof offer.open === 'function' && offer.open());
    """

    public static let noMeetingMessage = "Open a meeting note to move it to a folder."

    /// The page's answer to `openScript`: only a real `true` means the menu opened.
    public static func opened(_ answer: Any?) -> Bool {
        (answer as? Bool) == true
    }
}
