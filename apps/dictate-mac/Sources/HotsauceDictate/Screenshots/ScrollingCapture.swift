import AppKit
import DictateCore
import ScreenCaptureKit

/// Scrolling capture (docs/PLAN-screenshots.md R21): scrolls the page under the chosen area a bit
/// at a time and joins the frames into one tall picture. Without Accessibility, or when the page
/// doesn't answer, the person scrolls and this watches. What to do next is `ScrollDriver`, and the
/// joining is `ScrollStitcher`, both in DictateCore; this file grabs, scrolls and shows the bar.
@MainActor
final class ScrollingCapture {
    enum End {
        case picture(CGImage, note: String?)
        case failed
    }

    let screen: NSScreen
    private let display: CaptureDisplay
    /// Global points, origin top-left.
    private let rect: CGRect
    private let bar = ScrollingBar()
    private let onEnd: (End) -> Void
    private var task: Task<Void, Never>?
    private var finishRequested = false

    init(rect: CGRect, of frozen: FrozenDisplay, onEnd: @escaping (End) -> Void) {
        self.rect = rect
        display = frozen.display
        screen = frozen.screen
        self.onEnd = onEnd
        bar.onDone = { [weak self] in self?.finish() }
    }

    var onCancel: () -> Void {
        get { bar.onCancel }
        set { bar.onCancel = newValue }
    }

    func start(excluding others: Set<Int>) {
        bar.show(around: rect, on: screen)
        task = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let end = try await self.run(excluding: others)
                self.bar.close()
                if !Task.isCancelled { self.onEnd(end) }
            } catch {
                self.bar.close()
                if !Task.isCancelled { self.onEnd(.failed) }
            }
        }
    }

    /// Done, or the shortcut: keep what there is.
    func finish() {
        finishRequested = true
    }

    /// Esc or Cancel: keep nothing.
    func cancel() {
        task?.cancel()
        bar.close()
    }

    private func run(excluding others: Set<Int>) async throws -> End {
        // Let the overlay leave the screen and the bar arrive on it, so the filter can find it.
        try await Task.sleep(for: .milliseconds(200))
        let grabber = try await ScreenCapture.grabber(for: display, rect: rect, excluding: others.union(bar.windowNumbers))
        let first = try await grabber.grab()
        guard let worker = ScrollWorker(first: first) else { return .failed }
        var driver = ScrollDriver(canScroll: Permissions.accessibilityGranted)
        let step = ScrollDriver.step(areaHeight: rect.height)
        let expected = Int((CGFloat(step) * display.scaleY).rounded())
        if driver.next == .scroll { park() }
        var reason = ScrollDriver.Reason.end
        do {
            reason = try await collect(grabber, worker, &driver, step: step, expected: expected)
        } catch {
            // What is joined so far is worth keeping.
            if Task.isCancelled || error is CancellationError { throw error }
            reason = .interrupted
        }
        try Task.checkCancellation()
        bar.say("Putting it together…")
        guard let image = await worker.image() else { return .failed }
        return .picture(image, note: reason.note)
    }

    /// Scrolls or watches until the page ends, or Done, and says why it stopped.
    private func collect(
        _ grabber: ScreenCapture.Grabber, _ worker: ScrollWorker, _ driver: inout ScrollDriver, step: Int, expected: Int
    ) async throws -> ScrollDriver.Reason {
        while !finishRequested {
            try Task.checkCancellation()
            switch driver.next {
            case .scroll:
                // Moving the pointer away pauses it, so Done can be clicked and nothing else is
                // ever scrolled.
                guard pointerIsOverPage else {
                    bar.say("Paused. Move the pointer back over the page.")
                    try await Task.sleep(for: .milliseconds(150))
                    continue
                }
                let height = await worker.height
                bar.say("Scrolling… \(height.formatted()) px tall")
                scroll(by: step)
                let image = try await settled(grabber, worker)
                let outcome = await worker.add(image, expected: expected)
                driver.after(outcome)
            case .lookAgain:
                try await Task.sleep(for: .milliseconds(300))
                let image = try await settled(grabber, worker)
                let outcome = await worker.add(image, expected: expected)
                driver.after(outcome)
            case .watch:
                let height = await worker.height
                bar.say(driver.hasLostPlace
                    ? "Lost the place. Scroll back up a little."
                    : "Scroll down slowly, then click Done · \(height.formatted()) px tall")
                let image = try await grab(grabber)
                let outcome = await worker.watch(image)
                driver.after(outcome)
                try await Task.sleep(for: .milliseconds(40))
            case let .finish(why):
                return why
            }
        }
        guard driver.next == .watch else { return .end }
        // The last bit scrolled just before Done.
        let image = try await settled(grabber, worker)
        switch await worker.add(image, expected: nil) {
        case .lost: return .lostPlace
        case .full: return .full
        case .still, .added, .waiting: return .end
        }
    }

    /// One frame, with a second try: a display that changes for a moment can refuse one.
    private func grab(_ grabber: ScreenCapture.Grabber) async throws -> CGImage {
        do {
            return try await grabber.grab()
        } catch {
            try await Task.sleep(for: .milliseconds(200))
            return try await grabber.grab()
        }
    }

    /// Grabs until two frames in a row are the same (smooth scrolling has stopped), or a second
    /// has gone by (something on the page never stops).
    private func settled(_ grabber: ScreenCapture.Grabber, _ worker: ScrollWorker) async throws -> CGImage {
        try await Task.sleep(for: .milliseconds(120))
        var image = try await grab(grabber)
        for _ in 0..<8 {
            try Task.checkCancellation()
            try await Task.sleep(for: .milliseconds(70))
            let next = try await grab(grabber)
            if await worker.areSame(image, next) { return next }
            image = next
        }
        return image
    }

    // MARK: The pointer and the wheel

    /// Where the pointer waits: in the upper part of the area, so what it hovers never falls in
    /// the rows a step adds at the bottom.
    private var parking: CGPoint { CGPoint(x: rect.midX, y: rect.minY + rect.height * 0.3) }

    private func park() {
        CGWarpMouseCursorPosition(parking)
        // Without this the mouse is ignored for a moment after a warp.
        CGAssociateMouseAndMouseCursorPosition(1)
    }

    private var pointerIsOverPage: Bool {
        guard let point = CGEvent(source: nil)?.location else { return false }
        return rect.contains(point) && !bar.frame.contains(point)
    }

    /// Scrolls the page down, in small bites as a wheel would.
    private func scroll(by points: Int) {
        guard let point = CGEvent(source: nil)?.location else { return }
        var left = points
        while left > 0 {
            let bite = min(left, 100)
            left -= bite
            let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(-bite), wheel2: 0, wheel3: 0)
            event?.location = point
            event?.post(tap: .cghidEventTap)
        }
    }
}

/// The frames and the matching, off the main thread.
private actor ScrollWorker {
    private var stitcher: ScrollStitcher
    private var lastSeen: ScrollFrame?

    init?(first: CGImage) {
        guard let stitcher = ScrollStitcher(first: first) else { return nil }
        self.stitcher = stitcher
    }

    var height: Int { stitcher.height }

    func add(_ image: CGImage, expected: Int?) -> ScrollDriver.Outcome {
        stitcher.add(image, expected: expected)
    }

    /// A frame while the person scrolls.
    func watch(_ image: CGImage) -> ScrollDriver.Outcome {
        let frame = ScrollStitcher.frame(image)
        defer { lastSeen = frame }
        return stitcher.add(image, steady: ScrollStitcher.isSteady(lastSeen, frame))
    }

    func areSame(_ one: CGImage, _ other: CGImage) -> Bool {
        ScrollStitcher.isSteady(ScrollStitcher.frame(one), ScrollStitcher.frame(other))
    }

    func image() -> CGImage? { stitcher.image() }
}

/// An outline around the area, which clicks pass through, and a dark bar beside it with what is
/// happening, Cancel and Done. Both are left out of the picture.
@MainActor
final class ScrollingBar {
    var onDone: () -> Void = {}
    var onCancel: () -> Void = {}

    private var panels: [NSPanel] = []
    private var label: NSTextField?
    /// The bar, in global points with the origin top-left.
    private(set) var frame: CGRect = .null

    var windowNumbers: Set<Int> { Set(panels.map(\.windowNumber)) }

    static let size = CGSize(width: 530, height: 44)
    private static let border: CGFloat = 3

    func show(around rect: CGRect, on screen: NSScreen) {
        close()
        let mainHeight = NSScreen.screens.first?.frame.height ?? screen.frame.height
        let area = CaptureGeometry.flipped(rect, mainDisplayHeight: mainHeight)

        let outline = makePanel(area.insetBy(dx: -Self.border, dy: -Self.border))
        outline.ignoresMouseEvents = true
        let edge = NSView()
        edge.wantsLayer = true
        edge.layer?.borderWidth = Self.border
        edge.layer?.borderColor = CaptureMarks.accent.cgColor
        outline.contentView = edge

        let place = Self.place(area: area, visible: screen.visibleFrame)
        let bar = makePanel(place)
        bar.hasShadow = true
        bar.contentView = makeBar()
        frame = CaptureGeometry.flipped(place, mainDisplayHeight: mainHeight)
        panels = [outline, bar]
        for panel in panels { panel.orderFrontRegardless() }
    }

    func say(_ text: String) {
        if label?.stringValue != text { label?.stringValue = text }
    }

    func close() {
        for panel in panels { panel.orderOut(nil) }
        // Closed from inside its own button's click: keep them alive until that event is done.
        let closed = panels
        DispatchQueue.main.async { _ = closed }
        panels = []
        label = nil
        frame = .null
    }

    /// Below the area, or above it, or inside its bottom edge when it fills the screen. AppKit
    /// coordinates (y up).
    static func place(area: CGRect, visible: CGRect) -> CGRect {
        let x = min(max(area.midX - size.width / 2, visible.minX + 8), visible.maxX - size.width - 8)
        let below = area.minY - size.height - 12, above = area.maxY + 12
        let y = below >= visible.minY + 8 ? below : above + size.height <= visible.maxY - 8 ? above : max(area.minY, visible.minY) + 16
        return CGRect(x: x, y: y, width: size.width, height: size.height)
    }

    private func makePanel(_ frame: CGRect) -> NSPanel {
        let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.canHide = false // Still shown after ⌘Q or Paste hide the app (learnings/mac-app-calls.md).
        panel.isReleasedWhenClosed = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.animationBehavior = .none
        return panel
    }

    private func makeBar() -> NSView {
        let label = NSTextField(labelWithString: "Scrolling…")
        label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        label.textColor = CaptureMarks.pillText
        label.lineBreakMode = .byTruncatingTail
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        label.setContentHuggingPriority(.defaultLow, for: .horizontal)
        self.label = label

        let cancel = BarButton(title: "Cancel", target: self, action: #selector(cancelPressed))
        let done = BarButton(title: "Done", target: self, action: #selector(donePressed))
        done.bezelColor = CaptureMarks.accent
        for button in [cancel, done] { button.bezelStyle = .rounded }

        let stack = NSStackView(views: [label, cancel, done])
        stack.orientation = .horizontal
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 0, left: 16, bottom: 0, right: 10)
        stack.appearance = NSAppearance(named: .darkAqua)
        stack.wantsLayer = true
        stack.layer?.backgroundColor = CaptureMarks.pill.cgColor
        stack.layer?.cornerRadius = Self.size.height / 2
        return stack
    }

    @objc private func donePressed() { onDone() }
    @objc private func cancelPressed() { onCancel() }
}

/// Works on the first click, with the app in the background.
private final class BarButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
