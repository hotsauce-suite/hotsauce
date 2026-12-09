import IOKit

/// Whether a MacBook's lid is closed (clamshell, with an external display), from the power
/// manager's AppleClamshellState. False on Macs without a lid (docs/PLAN-dictate-polish.md, R13).
enum Lid {
    static var isClosed: Bool {
        let root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
        guard root != 0 else { return false }
        defer { IOObjectRelease(root) }
        let value = IORegistryEntryCreateCFProperty(root, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue()
        return (value as? Bool) ?? false
    }
}
