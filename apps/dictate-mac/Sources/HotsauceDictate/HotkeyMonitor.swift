import AppKit
import CoreGraphics
import DictateCore

/// Watches the keyboard everywhere with a CGEventTap (needs Accessibility) and turns the hotkey
/// into the state machine's events. Swallows Esc only while a dictation is recording or a
/// screenshot is being taken, and always swallows the screenshot shortcut.
///
/// The tap runs on its own thread and never waits for the main one (docs/PLAN-fast-shortcut.md).
/// Every key on the Mac waits for the tap's answer, and macOS switches a tap off when it answers
/// late, so a main thread busy starting the microphone must never hold it. Events reach the
/// handlers on the main thread, in order, through `deliver`. Whether to swallow Esc or the send key
/// is decided on the tap's thread from `armed`, which the main thread keeps current.
final class HotkeyMonitor {
    enum Event {
        case keyDown(TimeInterval, source: HotkeyStateMachine.Source)
        case keyUp(TimeInterval)
        case otherKey
        case escape
        /// The member's send key while dictating (docs/PLAN-dictate-send-and-sounds.md, R8).
        case send
    }

    /// What the tap may swallow now (R3). Changed on the main thread, in one step, whenever it
    /// changes; read on the tap's.
    func updateArmed(_ change: (inout TapArming) -> Void) {
        locked { change(&_armed) }
    }
    private var _armed = TapArming()
    /// Set by `stop`: the tap's own state is reset at its next event, before that event counts.
    private var needsReset = false
    private var ownedKeys: Set<Hotkey> = []
    private var ownsMouseButton = false
    private var primaryChanged = false

    /// Ownership is resolved on main; the tap only reads a snapshot.
    func updateOwnership(keys: Set<Hotkey>, mouse: Bool) {
        locked {
            if ownedKeys.contains(_hotkey) && !keys.contains(_hotkey) { primaryChanged = true }
            if let alternate = _writeOutHotkey, !keys.contains(alternate) { writeOutHotkeyChanged = true }
            if ownsMouseButton && !mouse { mouseButtonChanged = true }
            ownedKeys = keys
            ownsMouseButton = mouse
        }
    }

    /// Whether a key press is the member's send key. Asked on the tap's thread, only while
    /// `armed.sendReady`, so it must be quick and safe off the main thread.
    var isSendKey: (_ keyCode: Int64, _ flags: UInt64) -> Bool = { _, _ in false }

    /// Set on the main thread, read on the tap's.
    var hotkey: Hotkey {
        get { locked { _hotkey } }
        set {
            locked {
                if newValue != _hotkey { primaryChanged = true }
                _hotkey = newValue
            }
        }
    }
    private var _hotkey: Hotkey
    /// Optional second modifier key that triggers a single Write it out dictation
    /// (docs/PLAN-dictate-mode-shortcut.md, R1). Set on the main thread, read on the tap's.
    var writeOutHotkey: Hotkey? {
        get { locked { _writeOutHotkey } }
        set {
            locked {
                if newValue != _writeOutHotkey { writeOutHotkeyChanged = true }
                _writeOutHotkey = newValue
            }
        }
    }
    private var _writeOutHotkey: Hotkey?
    private var writeOutHotkeyChanged = false
    /// A mouse side button that works as the dictation key (docs/PLAN-dictate-polish.md, R15).
    /// Set on the main thread, read on the tap's.
    var mouseButton: MouseButton {
        get { locked { _mouseButton } }
        set {
            locked {
                // A press of the old button can't be released any more: ended at the next event.
                if newValue != _mouseButton { mouseButtonChanged = true }
                _mouseButton = newValue
            }
        }
    }
    private var _mouseButton: MouseButton = .off
    private var mouseButtonChanged = false
    /// Only touched on the tap's thread.
    private var mouseButtonIsDown = false
    /// Called on the main thread. For `.escape` and `.send`, return whether it did something: the
    /// tap swallowed the key, and puts it back for the app when it didn't.
    var handler: (Event) -> Bool = { _ in false }

    /// The screenshot chord (docs/PLAN-screenshots.md R7). A keyDown that matches it is always
    /// swallowed, so the front app never types it. Set on the main thread, read on the tap's.
    var screenshotShortcut: ScreenshotShortcut? {
        get { locked { _screenshotShortcut } }
        set { locked { _screenshotShortcut = newValue } }
    }
    private var _screenshotShortcut: ScreenshotShortcut?
    enum ScreenshotKey {
        case shortcut
        case escape
    }
    /// Called on the main thread. For `.escape`, return true when it cancelled a capture;
    /// otherwise Esc goes on to Dictate.
    var screenshotHandler: (ScreenshotKey) -> Bool = { _ in false }

    /// Written on the main thread under `lock`; the tap's thread reads it under `lock`.
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    /// Only touched on the tap's thread (`stop` has them reset there, through `needsReset`).
    private var hotkeyIsDown = false
    private var writeOutKeyIsDown = false
    /// The send key that just ended a dictation: its auto-repeats are swallowed too, so holding it
    /// a moment long doesn't type spaces before the words land.
    private var sentWith: Int64?
    private static let escapeKeyCode: Int64 = 53
    private let lock = NSLock()

    init(hotkey: Hotkey, writeOutHotkey: Hotkey? = nil) {
        _hotkey = hotkey
        _writeOutHotkey = writeOutHotkey
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// Hands an event to `handler` on the main thread, after the ones before it. New event types
    /// (a mouse button, say) go through here too: never call a handler from the tap's thread.
    private func deliver(_ event: Event) {
        DispatchQueue.main.async { [weak self] in _ = self?.handler(event) }
    }

    /// A key the tap swallowed (Esc, the send key), handled on the main thread; when the main
    /// thread had moved on and it did nothing, the key is put back so the app still gets it.
    private func deliverSwallowed(_ event: Event, keyCode: Int64, flags: CGEventFlags) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let acted: Bool
            if case .escape = event {
                // A capture under way takes Esc first, as before.
                acted = self.screenshotHandler(.escape) || self.handler(.escape)
            } else {
                acted = self.handler(event)
            }
            if !acted { Inserter.repost(keyCode: keyCode, flags: flags) }
        }
    }

    private final class RunLoopHolder: @unchecked Sendable {
        var runLoop: CFRunLoop?
    }

    /// The tap's thread, with its own run loop: started once and kept for the app's life.
    private static let tapRunLoop: CFRunLoop = {
        let holder = RunLoopHolder()
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread {
            holder.runLoop = CFRunLoopGetCurrent()
            // A run loop with nothing in it returns at once: a timer that never fires keeps it.
            let keepAlive = CFRunLoopTimerCreateWithHandler(nil, .greatestFiniteMagnitude, 0, 0, 0) { _ in }
            CFRunLoopAddTimer(CFRunLoopGetCurrent(), keepAlive, .commonModes)
            ready.signal()
            while true { CFRunLoopRun() }
        }
        thread.name = "Hotsauce key tap"
        thread.qualityOfService = .userInteractive
        thread.start()
        ready.wait()
        return holder.runLoop!
    }()

    var isRunning: Bool { locked { tap }.map { CGEvent.tapIsEnabled(tap: $0) } ?? false }

    /// Starts the tap; false when Accessibility isn't granted yet. On the main thread.
    @discardableResult
    func start() -> Bool {
        if let tap = locked({ tap }) {
            // macOS can switch a tap off; switching it back on is usually all it needs.
            if CFMachPortIsValid(tap), !CGEvent.tapIsEnabled(tap: tap) { CGEvent.tapEnable(tap: tap, enable: true) }
            if CFMachPortIsValid(tap), CGEvent.tapIsEnabled(tap: tap) { return true }
            // A tap that died (Accessibility turned off and on again) is made afresh.
            stop()
        }
        let mask = (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.keyDown.rawValue)
            | (1 << CGEventType.otherMouseDown.rawValue) | (1 << CGEventType.otherMouseUp.rawValue)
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
        locked {
            self.tap = tap
            self.source = source
        }
        CFRunLoopAddSource(Self.tapRunLoop, source, .commonModes)
        CFRunLoopWakeUp(Self.tapRunLoop)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    /// On the main thread.
    func stop() {
        let (tap, source) = locked { () -> (CFMachPort?, CFRunLoopSource?) in
            defer {
                self.tap = nil
                self.source = nil
            }
            return (self.tap, self.source)
        }
        if let tap { CGEvent.tapEnable(tap: tap, enable: false) }
        if let source { CFRunLoopRemoveSource(Self.tapRunLoop, source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        // The tap's own state is reset on its thread, at the next event (of this tap or a new one).
        locked { needsReset = true }
    }

    /// On the tap's thread: ends a side-button press whose release this tap won't see.
    private func releaseMouseButton() {
        guard mouseButtonIsDown else { return }
        setDown(mouse: false, time: ProcessInfo.processInfo.systemUptime)
    }

    /// On the tap's thread: ends a write-out key press whose release this tap won't see.
    private func releaseWriteOutKey() {
        guard writeOutKeyIsDown else { return }
        setDown(writeOut: false, time: ProcessInfo.processInfo.systemUptime)
    }

    /// On the tap's thread. The keyboard keys and the side button share one dictation trigger: it
    /// goes down when the first of them does and up when the last of them is let go.
    private func setDown(hotkey: Bool? = nil, writeOut: Bool? = nil, mouse: Bool? = nil, source: HotkeyStateMachine.Source? = nil, time: TimeInterval) {
        let before = hotkeyIsDown || writeOutKeyIsDown || mouseButtonIsDown
        if let hotkey { hotkeyIsDown = hotkey }
        if let writeOut { writeOutKeyIsDown = writeOut }
        if let mouse { mouseButtonIsDown = mouse }
        let after = hotkeyIsDown || writeOutKeyIsDown || mouseButtonIsDown
        if before != after {
            if let source, after { deliver(.keyDown(time, source: source)) }
            if !after { deliver(.keyUp(time)) }
        }
    }

    /// On the tap's thread. Never waits for the main thread.
    private func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        // Our own ⌘V must not read as a shortcut that cancels the next dictation.
        if event.getIntegerValueField(.eventSourceUserData) == Inserter.syntheticMarker {
            return Unmanaged.passUnretained(event)
        }
        lock.lock()
        let hotkey = _hotkey
        let ownedKeys = self.ownedKeys
        let ownsMouseButton = self.ownsMouseButton
        let primaryChanged = self.primaryChanged
        self.primaryChanged = false
        let writeOutHotkey = _writeOutHotkey
        let writeOutChanged = writeOutHotkeyChanged
        writeOutHotkeyChanged = false
        let screenshotShortcut = _screenshotShortcut
        let armed = _armed
        let mouseButton = _mouseButton
        let mouseChanged = mouseButtonChanged
        mouseButtonChanged = false
        let tap = self.tap
        let reset = needsReset
        needsReset = false
        lock.unlock()
        if reset {
            hotkeyIsDown = false
            writeOutKeyIsDown = false
            sentWith = nil
            mouseButtonIsDown = false
        }
        if primaryChanged, hotkeyIsDown {
            setDown(hotkey: false, time: ProcessInfo.processInfo.systemUptime)
        }
        if writeOutChanged { releaseWriteOutKey() }
        if mouseChanged { releaseMouseButton() }
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // macOS turns a slow tap off; turn it back on, and catch up on a release missed meanwhile.
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            let flags = CGEventSource.flagsState(.combinedSessionState).rawValue
            if hotkeyIsDown, flags & hotkey.flagMask == 0 {
                setDown(hotkey: false, time: ProcessInfo.processInfo.systemUptime)
            }
            if writeOutKeyIsDown, let wo = writeOutHotkey, flags & wo.flagMask == 0 {
                setDown(writeOut: false, time: ProcessInfo.processInfo.systemUptime)
            }
            if mouseButtonIsDown, let number = mouseButton.buttonNumber,
               let button = CGMouseButton(rawValue: UInt32(number)),
               !CGEventSource.buttonState(.combinedSessionState, button: button) {
                releaseMouseButton()
            }
            return Unmanaged.passUnretained(event)
        case .flagsChanged:
            let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
            let flags = event.flags.rawValue
            if ownedKeys.contains(hotkey), let down = hotkey.isDown(keyCode: keyCode, flags: flags), down != hotkeyIsDown {
                // While the other dictation key is already held (e.g. Right ⇧ pressed for Shift-to-Send),
                // don't latch a second down state that would suppress key-up on release.
                if !down || !writeOutKeyIsDown {
                    setDown(hotkey: down, source: .primary(hotkey), time: TimeInterval(event.timestamp) / 1_000_000_000)
                }
            } else if let wo = writeOutHotkey, wo != hotkey, ownedKeys.contains(wo),
                      let down = wo.isDown(keyCode: keyCode, flags: flags), down != writeOutKeyIsDown {
                if !down || !hotkeyIsDown {
                    setDown(writeOut: down, source: .writeOut(wo), time: TimeInterval(event.timestamp) / 1_000_000_000)
                }
            }
            return Unmanaged.passUnretained(event)
        case .keyDown:
            let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
            let flags = event.flags.rawValue
            let repeated = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
            if let shortcut = screenshotShortcut, shortcut.matches(keyCode: keyCode, flags: flags) {
                if !repeated {
                    // A chord made with a dictation key (Right ⌥⇧4) is a shortcut, not a dictation.
                    if hotkeyIsDown || writeOutKeyIsDown { deliver(.otherKey) }
                    DispatchQueue.main.async { [weak self] in _ = self?.screenshotHandler(.shortcut) }
                }
                return nil
            }
            if repeated, keyCode == sentWith { return nil }
            if !repeated { sentWith = nil }
            // The send key ends the dictation and never reaches the app (R8).
            if !repeated, armed.sends(isSendKey: armed.sendReady && isSendKey(keyCode, flags), repeated: false) {
                sentWith = keyCode
                // The send ends the recording: later keys aren't swallowed while main catches up.
                updateArmed {
                    $0.recording = false
                    $0.sendReady = false
                }
                deliverSwallowed(.send, keyCode: keyCode, flags: event.flags)
                return nil
            }
            if keyCode == Self.escapeKeyCode {
                // While a dictation key is held a recording is starting, even if main hasn't said so yet.
                guard armed.swallowsEscape(hotkeyHeld: hotkeyIsDown || writeOutKeyIsDown) else { return Unmanaged.passUnretained(event) }
                deliverSwallowed(.escape, keyCode: keyCode, flags: event.flags)
                return nil
            }
            // Key repeats of a held key aren't new shortcuts.
            if !repeated { deliver(.otherKey) }
            return Unmanaged.passUnretained(event)
        case .otherMouseDown, .otherMouseUp:
            // The picked side button is the dictation key, and never reaches the app (R15).
            let button = event.getIntegerValueField(.mouseEventButtonNumber)
            guard ownsMouseButton, mouseButton.matches(buttonNumber: button) else { return Unmanaged.passUnretained(event) }
            let down = type == .otherMouseDown
            if down != mouseButtonIsDown {
                setDown(mouse: down, source: .mouse(Int(button)), time: TimeInterval(event.timestamp) / 1_000_000_000)
            }
            return nil
        default:
            return Unmanaged.passUnretained(event)
        }
    }
}
