import AppKit
import DictateCore

/// Take Screenshot in the app's menu and the menu bar menu, showing the shortcut (works even when
/// the key tap isn't running).
extension AppDelegate {
    func screenshotMenuItem(title: String) -> NSMenuItem {
        let shortcut = screenshots.shortcut
        let item = NSMenuItem(title: title, action: #selector(takeScreenshot), keyEquivalent: shortcut.keyEquivalent ?? "")
        item.keyEquivalentModifierMask = NSEvent.ModifierFlags(rawValue: UInt(shortcut.modifiers.rawValue))
        item.target = self
        return item
    }

    /// Keeps the item's shortcut current after Settings changes it.
    func refreshScreenshotItem(_ item: NSMenuItem) -> Bool {
        let shortcut = screenshots.shortcut
        item.keyEquivalent = shortcut.keyEquivalent ?? ""
        item.keyEquivalentModifierMask = NSEvent.ModifierFlags(rawValue: UInt(shortcut.modifiers.rawValue))
        return true
    }

    /// Take Screenshot in 3 Seconds, Capture Last Area and Capture Scrolling Page
    /// (docs/PLAN-screenshots.md R16, R17, R21).
    func screenshotMoreItems() -> [NSMenuItem] {
        let timer = NSMenuItem(title: "Take Screenshot in 3 Seconds", action: #selector(takeScreenshotAfterTimer), keyEquivalent: "")
        timer.target = self
        let scrolling = NSMenuItem(title: "Capture Scrolling Page", action: #selector(captureScrollingPage), keyEquivalent: "")
        scrolling.target = self
        let last = NSMenuItem(title: "Capture Last Area", action: #selector(captureLastArea), keyEquivalent: "")
        last.target = self
        let open = NSMenuItem(title: "Open Image in Editor…", action: #selector(openImageInEditor), keyEquivalent: "")
        open.target = self
        let paste = NSMenuItem(title: "Edit Image from Clipboard", action: #selector(editClipboardImage), keyEquivalent: "")
        paste.target = self
        return [timer, last, scrolling, open, paste]
    }

    @objc func openImageInEditor() {
        screenshots.openImage()
    }

    @objc func editClipboardImage() {
        screenshots.editClipboardImage()
    }

    @objc func takeScreenshotAfterTimer() {
        // The countdown starts once the menu has closed.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            self?.screenshots.takeScreenshotAfterTimer()
        }
    }

    @objc func captureLastArea() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            self?.screenshots.captureLastArea()
        }
    }

    @objc func captureScrollingPage() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            self?.screenshots.captureScrollingPage()
        }
    }

    @objc func takeScreenshot() {
        // Let the menu finish closing first, so it isn't in the picture.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            self?.screenshots.shortcutPressed()
        }
    }
}

/// File → Edit Last Screenshot and Recent Screenshots (the last five, newest first).
extension AppDelegate {
    func screenshotEditItems() -> [NSMenuItem] {
        let last = NSMenuItem(title: "Edit Last Screenshot", action: #selector(editLastScreenshot), keyEquivalent: "")
        last.target = self
        let recent = NSMenuItem(title: "Recent Screenshots", action: nil, keyEquivalent: "")
        let menu = NSMenu(title: "Recent Screenshots")
        menu.delegate = recentScreenshotsMenu
        recent.submenu = menu
        return [last, recent]
    }

    @objc func editLastScreenshot() {
        screenshots.editLast()
    }
}

/// Fills Recent Screenshots when it opens.
@MainActor
final class RecentScreenshotsMenu: NSObject, NSMenuDelegate {
    let controller: () -> ScreenshotController

    init(controller: @escaping () -> ScreenshotController) {
        self.controller = controller
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let shots = controller().recent.items
        if shots.isEmpty {
            let none = NSMenuItem(title: "No screenshots yet", action: nil, keyEquivalent: "")
            none.isEnabled = false
            menu.addItem(none)
        }
        let formatter = DateFormatter()
        formatter.dateStyle = .none
        formatter.timeStyle = .medium
        for (index, shot) in shots.enumerated() {
            let item = NSMenuItem(title: "\(formatter.string(from: shot.takenAt))  ·  \(shot.image.width) × \(shot.image.height)", action: #selector(open(_:)), keyEquivalent: "")
            item.target = self
            item.tag = index
            menu.addItem(item)
        }
    }

    @objc private func open(_ sender: NSMenuItem) {
        let shots = controller().recent.items
        guard shots.indices.contains(sender.tag) else { return }
        controller().edit(shots[sender.tag])
    }
}
