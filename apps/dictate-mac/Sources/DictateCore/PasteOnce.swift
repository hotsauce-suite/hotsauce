import Foundation

/// One dictation puts its words in once (docs/PLAN-dictate-paste-once.md, R1). Every dictation
/// gets a number when it is sent; the paste claims that number, and a second claim is refused, so
/// no path (a late stream answer, an on-device fallback, a retry) can paste the same dictation again.
public struct PasteOnce: Equatable, Sendable {
    private var next = 0
    /// The most recent claims. Older ones are folded into `floor`: nothing at or below it pastes.
    private var claimed: [Int] = []
    private var floor = 0
    private static let remembered = 32

    public init() {}

    /// A fresh number for a dictation that is about to be written up.
    public mutating func begin() -> Int {
        next += 1
        return next
    }

    /// True the first time a dictation's words are put in; false for every later try.
    public mutating func claim(_ dictation: Int) -> Bool {
        guard dictation > floor, dictation <= next, !claimed.contains(dictation) else { return false }
        claimed.append(dictation)
        if claimed.count > Self.remembered, let lowest = claimed.min() {
            floor = max(floor, lowest)
            claimed.removeAll { $0 <= floor }
        }
        return true
    }
}

/// Only one copy of the app may listen to the keyboard (R2). Two copies with the same bundle id
/// (one opened from the disk image or Downloads, one in Applications) each record the same key
/// press, each write it up and each paste it: the member sees the sentence twice, written up two
/// slightly different ways. Pure, so it is tested without launching anything.
public enum OneCopy {
    public struct Copy: Equatable, Sendable {
        public let pid: Int32
        /// Directly in an Applications folder.
        public let installed: Bool
        /// Its build number (CFBundleVersion); 0 when unknown.
        public let build: Int

        public init(pid: Int32, installed: Bool, build: Int = 0) {
            self.pid = pid
            self.installed = installed
            self.build = build
        }

        /// Installed beats not installed; then the newer build. Equal ranks: neither beats the other.
        func outranks(_ other: Copy) -> Bool {
            if installed != other.installed { return installed }
            return build > other.build
        }
    }

    public enum Decision: Equatable, Sendable {
        /// Nothing else is running: carry on.
        case run
        /// This copy is the installed one: the others quit, and this one carries on.
        case quitOthers([Int32])
        /// Another copy keeps running: this one brings it forward and quits.
        case quitSelf(activate: Int32)
    }

    /// The installed copy wins, then the newer build (an old Hearth.app left running gives way to
    /// the new Hotsauce.app); between equals, the one already running stays.
    public static func decide(me: Copy, others: [Copy]) -> Decision {
        let others = others.filter { $0.pid != me.pid }
        guard let first = others.first else { return .run }
        if others.allSatisfy({ me.outranks($0) }) {
            return .quitOthers(others.map(\.pid))
        }
        // The best of the others: none outranks it.
        let best = others.first { candidate in !others.contains { $0.outranks(candidate) } } ?? first
        return .quitSelf(activate: best.pid)
    }
}
