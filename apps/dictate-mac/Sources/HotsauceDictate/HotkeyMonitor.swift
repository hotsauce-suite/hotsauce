import AppKit
import CoreGraphics
import DictateCore

/// Watches the keyboard everywhere with a CGEventTap (needs Accessibility) and turns the hotkey
/// into the state machine's events. Swallows Esc only while a dictation is recording or a
/// screenshot is being taken, and always swallows the screenshot shortcut.
///
/// The tap runs on its own thread, never the main one (docs/PLAN-fast-shortcut.md). Every key on
/// the Mac waits for the tap's answer, and macOS switches a tap off when it answers late, so a
/// main thread busy starting the microphone must never hold it. Events reach `handler` on the main
/// thread, in order, through `deliver`; only Esc and the send key wait for main's answer, and then
/// only for `answerBudget`.
final class HotkeyMonitor {
    enum Event {
        case keyDown(TimeInterval)
        case keyUp(TimeInterval)
        case otherKey
        case escape
        /// The member's send key while dictating (docs/PLAN-dictate-send-and-sounds.md, R8).
        case send
    }

    /// Whether a key press is the send key now: only while a dictation is recording. Called on the
    /// main thread, while the tap waits, so it must be quick.
    var isSendKey: (_ keyCode: Int64, _ flags: UInt64) -> Bool = { _, _ in false }
    /// Whether a key press could be the send key at all, asked on the tap's thread so ordinary
    /// typing never waits for the main thread. Must be safe off the main thread.
    var mightBeSendKey: (_ keyCode: Int64, _ flags: UInt64) -> Bool = { _, _ in false }

    /// Set on the main thread, read on the tap's.
    var hotkey: Hotkey {
        get { locked { _hotkey } }
        set { locked { _hotkey = newValue } }
    }
    private var _hotkey: Hotkey
    /// Called on the main thread. For `.escape`, return true to swallow the key.
    var handler: (Event) -> Bool = { _ in false }

    /// The screenshot chord (docs/PLAN-screenshots.md R7). A keyDown that matches it is always
    /// swallowed, so the front app never types it.
    var screenshotShortcut: ScreenshotShortcut? {
        get { locked { _screenshotShortcut } }
        set { locked { _screenshotShortcut = newValue } }
    }
    private var _screenshotShortcut: ScreenshotShortcut?
    enum ScreenshotKey {
        case shortcut
        case escape
    }
    /// Called on the main thread. For `.escape`, return true when it cancelled a capture (and is
    /// swallowed); otherwise Esc goes on to Dictate.
    var screenshotHandler: (ScreenshotKey) -> Bool = { _ in false }

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var hotkeyIsDown = false
    /// The send key that just ended a dictation: its auto-repeats are swallowed too, so holding it
    /// a moment long doesn't type spaces before the words land.
    private var sentWith: Int64?
    private static let escapeKeyCode: Int64 = 53
    /// How long Esc or the send key waits for the main thread before it goes to the app as typed.
    /// Well under the second after which macOS switches a slow tap off.
    static let answerBudget: TimeInterval = 0.15
    private let lock = NSLock()

    init(hotkey: Hotkey) {
        _hotkey = hotkey
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// Hands an event to `handler` on the main thread, after the ones before it.
    private func deliver(_ event: Event) {
        DispatchQueue.main.async { [weak self] in _ = self?.handler(event) }
    }

    /// Asks the main thread something the tap must answer now; false (let the key through) when
    /// main is too busy to say within `answerBudget`.
    private func ask(_ question: @escaping (HotkeyMonitor) -> Bool) -> Bool {
        BoundedAsk.ask(on: .main, within: Self.answerBudget) { [weak self] in
            guard let self else { return false }
            return question(self)
        }
    }

    /// The thread the tap runs on, with its own run loop, started once and kept for the app's life.
    private static let tapRunLoop: CFRunLoop = {
        var runLoop: CFRunLoop?
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread {
            runLoop = CFRunLoopGetCurrent()
            // A run loop with nothing in it returns at once: a timer that never fires keeps it.
            let keepAlive = CFRunLoopTimerCreateWithHandler(nil, .greatestFiniteMagnitude, 0, 0, 0) { _ in }
            CFRunLoopAddTimer(runLoop, keepAlive, .commonModes)
            ready.signal()
            while true { CFRunLoopRun() }
        }
        thread.name = "Hotsauce key tap"
        thread.qualityOfService = .userInteractive
        thread.start()
        ready.wait()
        return runLoop!
    }()

    var isRunning: Bool { tap.map { CGEvent.tapIsEnabled(tap: $0) } ?? false }

    /// Starts the tap; false when Accessibility isn't granted yet.
    @discardableResult
    func start() -> Bool {
        if let tap {
            // macOS can switch a tap off; switching it back on is usually all it needs.
            if CFMachPortIsValid(tap), !CGEvent.tapIsEnabled(tap: tap) { CGEvent.tapEnable(tap: tap, enable: true) }
            if CFMachPortIsValid(tap), CGEvent.tapIsEnabled(tap: tap) { return true }
            // A tap that died (Accessibility turned off and on again) is made afresh.
            stop()
        }
        let mask = (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.keyDown.rawValue)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: CGEventMask(mask),
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                let monitor = Unmanaged<HotkeyMonitor>.fromOpaque(refcon).takeUnretainedValue()
                return monitor.handle(type: type, event: event)
            },
            userInfo: refcon
        ) else { return false }
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(Self.tapRunLoop, source, .commonModes)
        CFRunLoopWakeUp(Self.tapRunLoop)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
        self.source = source
        return true
    }

    func stop() {
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        if let source { CFRunLoopRemoveSource(Self.tapRunLoop, source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
        locked { hotkeyIsDown = false }
    }

    /// On the tap's thread. `hotkeyIsDown` and `sentWith` are only touched here (and by `stop`).
    private func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        lock.lock()
        let hotkey = _hotkey
        let screenshotShortcut = _screenshotShortcut
        lock.unlock()
        // Our own ⌘V must not read as a shortcut that cancels the next dictation.
        if event.getIntegerValueField(.eventSourceUserData) == Inserter.syntheticMarker {
            return Unmanaged.passUnretained(event)
        }
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // macOS turns a slow tap off; turn it back on, and catch up on a release missed meanwhile.
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            let flags = CGEventSource.flagsState(.combinedSessionState).rawValue
            if hotkeyIsDown, flags & hotkey.flagMask == 0 {
                hotkeyIsDown = false
                deliver(.keyUp(ProcessInfo.processInfo.systemUptime))
            }
            return Unmanaged.passUnretained(event)
        case .flagsChanged:
            let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
            if let down = hotkey.isDown(keyCode: keyCode, flags: event.flags.rawValue), down != hotkeyIsDown {
                hotkeyIsDown = down
                let time = TimeInterval(event.timestamp) / 1_000_000_000
                deliver(down ? .keyDown(time) : .keyUp(time))
            }
            return Unmanaged.passUnretained(event)
        case .keyDown:
            let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
            let repeated = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
            if let shortcut = screenshotShortcut, shortcut.matches(keyCode: keyCode, flags: event.flags.rawValue) {
                if !repeated {
                    // A chord made with the dictation key (Right ⌥⇧4) is a shortcut, not a dictation.
                    if hotkeyIsDown { deliver(.otherKey) }
                    DispatchQueue.main.async { [weak self] in _ = self?.screenshotHandler(.shortcut) }
                }
                return nil
            }
            if repeated, keyCode == sentWith { return nil }
            if !repeated { sentWith = nil }
            // The send key ends the dictation and never reaches the app (R8).
            let flags = event.flags.rawValue
            if !repeated, mightBeSendKey(keyCode, flags), ask({ monitor in
                guard monitor.isSendKey(keyCode, flags) else { return false }
                _ = monitor.handler(.send)
                return true
            }) {
                sentWith = keyCode
                return nil
            }
            if keyCode == Self.escapeKeyCode {
                let swallowed = ask { monitor in monitor.screenshotHandler(.escape) || monitor.handler(.escape) }
                return swallowed ? nil : Unmanaged.passUnretained(event)
            }
            // Key repeats of a held key aren't new shortcuts.
            if !repeated { deliver(.otherKey) }
            return Unmanaged.passUnretained(event)
        default:
            return Unmanaged.passUnretained(event)
        }
    }
}
