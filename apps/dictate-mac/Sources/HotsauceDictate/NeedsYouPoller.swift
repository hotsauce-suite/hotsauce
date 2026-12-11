import AppKit
import DictateCore

/// Needs you in the Mac app (docs/PLAN-needs-you.md R8): how many things wait on the member, on
/// the Dock icon and beside the menu bar icon, and the items for the menu bar menu. Every 30 seconds
/// it asks the suite through the signed-in page, as the notifications check does.
@MainActor
final class NeedsYouPoller {
    private let suite: SuiteWindow
    /// Whether This Mac's "Show the Needs you count" is on.
    private let showCount: () -> Bool
    /// The count or the items changed: the menu bar icon redraws.
    private let changed: () -> Void
    private var timer: Timer?
    private var running = false
    /// The last answer; nil until one arrives, or once the page is signed out.
    private(set) var reply: NeedsYouReply?

    init(suite: SuiteWindow, showCount: @escaping () -> Bool, changed: @escaping () -> Void) {
        self.suite = suite
        self.showCount = showCount
        self.changed = changed
    }

    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: ServerNotices.interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.check() }
        }
        // Not at once: the page needs a moment to load and sign in.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.check() }
    }

    /// Checks in a row that got no answer (signed out, an error page): after a few the count goes.
    private var misses = 0

    func check() {
        guard !running else { return }
        guard suite.server != nil else {
            // Disconnected: no stale count on the Dock.
            if reply != nil { reply = nil; apply() }
            return
        }
        running = true
        Task { @MainActor in
            defer { self.running = false }
            let result = await self.suite.apiGet(NeedsYou.path())
            if let result, result.status == 200, let body = result.body, let reply = NeedsYou.decode(body) {
                self.reply = reply
                self.misses = 0
            } else if let result, result.status == 401 || result.status == 403 {
                self.reply = nil
            } else {
                self.misses += 1
                if self.misses >= 3 { self.reply = nil }
            }
            self.apply()
        }
    }

    /// How many to show on the icons: none when the switch is off.
    var shownCount: Int {
        showCount() ? (reply?.count ?? 0) : 0
    }

    /// Puts the count on the Dock icon, then lets the menu bar icon follow.
    func apply() {
        let badge = NeedsYou.badge(shownCount)
        if NSApp.dockTile.badgeLabel != badge { NSApp.dockTile.badgeLabel = badge }
        changed()
    }
}
