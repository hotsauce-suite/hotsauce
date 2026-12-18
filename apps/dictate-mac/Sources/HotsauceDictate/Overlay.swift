import AppKit
import DictateCore
import SwiftUI

/// What the pill at the bottom of the screen shows.
final class OverlayModel: ObservableObject {
    enum Phase: Equatable {
        case recording
        case processing
        case message(String)
    }

    @Published var phase: Phase = .recording
    /// Recording for the Mac's own speech recognition: no connection (docs/PLAN-offline.md, A2.4).
    @Published var onDevice = false
    /// What the pill says while the Mac writes it up itself: offline, or "On this Mac" by choice.
    @Published var onDeviceLabel = "Offline: on-device"
    /// A warning while recording: the mic hears nothing, or the connection is slow
    /// (docs/PLAN-dictate-send-and-sounds.md, R13).
    @Published var hint: String?
    /// What the pill says while Hotsauce writes it up.
    @Published var processingText = "Writing it up…"
    /// True while the microphone is still waking up / negotiating before usable sound arrives.
    @Published var connecting = false
    /// Live captions while recording (docs/PLAN-live-dictation.md): settled words in white,
    /// in-progress words in soft grey.
    @Published var liveCommitted = ""
    @Published var liveInterim = ""
    /// Mode for this dictation, shown as a clickable badge on the floating pill
    /// (docs/PLAN-dictate-mode-shortcut.md, R2).
    @Published var mode: DictationMode = .clean
    @Published var isModeOverride = false
    /// Hands-free recordings expose a Pause/Resume button on the floating pill
    /// (docs/PLAN-dictate-pause-resume.md, R3).
    @Published var isHandsFree = false
    @Published var isPaused = false
    /// True when highlighted text in the focused app will be sent with this dictation
    /// (docs/PLAN-dictate-selected-text.md, R2).
    @Published var hasSelectedText = false
    /// Called when the member clicks the mode badge on the floating pill (no focus stolen).
    var onCycleMode: () -> Void = {}
    /// Called when the member clicks Pause/Resume on the floating pill (no focus stolen).
    var onTogglePause: () -> Void = {}
    /// Recent levels, oldest first, for the meter.
    @Published var levels: [Float] = Array(repeating: 0, count: 18)

    var hasLiveText: Bool { !liveCommitted.isEmpty || !liveInterim.isEmpty }

    func push(level: Float) {
        // Speech sits low on a linear scale; a square root spreads it across the bars.
        levels.removeFirst()
        levels.append(min(1, level.squareRoot() * 2.2))
    }

    func clearLive() {
        if !liveCommitted.isEmpty { liveCommitted = "" }
        if !liveInterim.isEmpty { liveInterim = "" }
    }
}

/// A panel that is never key or main, so showing it can't take focus from the app being typed in.
private final class NonActivatingPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// First click reaches the pill's controls even though the panel never becomes key and the app is inactive.
private final class FirstClickOverlayHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The floating pill: live level + live captions while recording, a spinner while Hotsauce works,
/// or a short message.
final class Overlay {
    private static let compactSize = NSSize(width: 580, height: 44)
    private static let liveSize = NSSize(width: 580, height: 108)

    let model = OverlayModel()
    private let panel: NSPanel
    private var hideWork: DispatchWorkItem?

    var onCycleMode: () -> Void {
        get { model.onCycleMode }
        set { model.onCycleMode = newValue }
    }

    var onTogglePause: () -> Void {
        get { model.onTogglePause }
        set { model.onTogglePause = newValue }
    }

    init() {
        panel = NonActivatingPanel(
            contentRect: NSRect(origin: .zero, size: Self.compactSize),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.canHide = false // Still shown after ⌘Q or Paste hide the app (learnings/mac-app-calls.md).
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovableByWindowBackground = false
        panel.contentView = FirstClickOverlayHostingView(rootView: OverlayView(model: model))
    }

    func showConnecting(
        onDevice: Bool = false,
        label: String = "Offline: on-device",
        mode: DictationMode = .clean,
        isModeOverride: Bool = false,
        isHandsFree: Bool = false,
        hasSelectedText: Bool = false
    ) {
        model.levels = Array(repeating: 0, count: model.levels.count)
        model.onDevice = onDevice
        model.onDeviceLabel = label
        model.mode = mode
        model.isModeOverride = isModeOverride
        model.isHandsFree = isHandsFree
        model.isPaused = false
        model.hasSelectedText = hasSelectedText
        model.connecting = true
        model.hint = nil
        model.clearLive()
        show(.recording, hideAfter: nil)
    }

    func showRecording(
        onDevice: Bool = false,
        label: String = "Offline: on-device",
        mode: DictationMode = .clean,
        isModeOverride: Bool = false,
        isHandsFree: Bool = false,
        hasSelectedText: Bool = false
    ) {
        model.levels = Array(repeating: 0, count: model.levels.count)
        model.onDevice = onDevice
        model.onDeviceLabel = label
        model.mode = mode
        model.isModeOverride = isModeOverride
        model.isHandsFree = isHandsFree
        model.isPaused = false
        model.hasSelectedText = hasSelectedText
        model.connecting = false
        model.hint = nil
        model.clearLive()
        show(.recording, hideAfter: nil)
    }

    func showPaused(
        onDevice: Bool = false,
        label: String = "Offline: on-device",
        mode: DictationMode = .clean,
        isModeOverride: Bool = false,
        hasSelectedText: Bool = false
    ) {
        model.levels = Array(repeating: 0, count: model.levels.count)
        model.onDevice = onDevice
        model.onDeviceLabel = label
        model.mode = mode
        model.isModeOverride = isModeOverride
        model.isHandsFree = true
        model.isPaused = true
        model.hasSelectedText = hasSelectedText
        model.connecting = false
        model.hint = nil
        show(.recording, hideAfter: nil)
    }

    func showResumed() {
        model.levels = Array(repeating: 0, count: model.levels.count)
        model.isHandsFree = true
        model.isPaused = false
        model.connecting = false
        model.hint = nil
        show(.recording, hideAfter: nil)
    }

    func setMode(_ mode: DictationMode, isOverride: Bool) {
        model.mode = mode
        model.isModeOverride = isOverride
    }

    func setHasSelectedText(_ value: Bool) {
        model.hasSelectedText = value
    }

    /// Updates live captions while recording (settled words in white, interim words in muted grey).
    func showLive(committed: String, interim: String) {
        guard model.phase == .recording else { return }
        let display = LivePreviewText.tail(committed: committed, interim: interim)
        guard display.committed != model.liveCommitted || display.interim != model.liveInterim else { return }
        let wasLive = model.hasLiveText
        model.liveCommitted = display.committed
        model.liveInterim = display.interim
        if model.hasLiveText != wasLive {
            resizeAndPosition(live: model.hasLiveText)
        }
    }

    func showProcessing() {
        model.connecting = false
        model.isPaused = false
        model.isHandsFree = false
        model.hasSelectedText = false
        model.clearLive()
        model.processingText = "Writing it up…"
        show(.processing, hideAfter: nil)
    }

    /// A warning beside the meter while recording.
    func showHint(_ text: String) {
        guard model.phase == .recording else { return }
        model.hint = text
    }

    /// Still writing it up, but slowly.
    func showSlow() {
        guard model.phase == .processing else { return }
        model.processingText = "Slow connection, still writing it up…"
    }

    func showMessage(_ text: String, seconds: TimeInterval = 2.5) {
        model.isPaused = false
        model.isHandsFree = false
        model.hasSelectedText = false
        model.clearLive()
        show(.message(text), hideAfter: seconds)
    }

    func hide() {
        hideWork?.cancel()
        model.isPaused = false
        model.isHandsFree = false
        model.hasSelectedText = false
        model.clearLive()
        panel.ignoresMouseEvents = true
        panel.orderOut(nil)
    }

    private func show(_ phase: OverlayModel.Phase, hideAfter seconds: TimeInterval?) {
        hideWork?.cancel()
        model.phase = phase
        panel.ignoresMouseEvents = (phase != .recording)
        resizeAndPosition(live: phase == .recording && model.hasLiveText)
        // orderFrontRegardless shows it without activating Hotsauce Dictate.
        panel.orderFrontRegardless()
        if let seconds {
            let work = DispatchWorkItem { [weak self] in self?.panel.orderOut(nil) }
            hideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
        }
    }

    /// Bottom centre of the screen the pointer is on.
    private func resizeAndPosition(live: Bool) {
        let size = live ? Self.liveSize : Self.compactSize
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return }
        panel.setFrame(
            NSRect(x: visible.midX - size.width / 2, y: visible.minY + 56, width: size.width, height: size.height),
            display: true
        )
    }
}

struct OverlayView: View {
    @ObservedObject var model: OverlayModel

    var body: some View {
        VStack(spacing: 6) {
            if model.phase == .recording, !model.connecting, model.hasLiveText {
                liveCaptionView
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .frame(maxWidth: 520, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(red: 0.14, green: 0.12, blue: 0.11).opacity(0.95)))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
            }
            HStack(spacing: 10) {
                switch model.phase {
                case .recording:
                    if model.isPaused {
                        Circle().fill(Color(red: 0.96, green: 0.72, blue: 0.25)).frame(width: 8, height: 8)
                        Text(model.hint ?? "Paused")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(.white.opacity(0.9))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        pauseResumeButton
                    } else if model.connecting {
                        ProgressView().controlSize(.small).colorScheme(.dark)
                        Text(model.hint ?? "Connecting microphone…")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(.white.opacity(0.85))
                            .lineLimit(1)
                            .truncationMode(.tail)
                    } else {
                        Circle().fill(Color(red: 1, green: 0.42, blue: 0.24)).frame(width: 8, height: 8)
                        HStack(alignment: .center, spacing: 3) {
                            ForEach(Array(model.levels.enumerated()), id: \.offset) { _, level in
                                Capsule()
                                    .fill(Color(red: 0.93, green: 0.6, blue: 0.27))
                                    .frame(width: 3, height: 4 + CGFloat(level) * 18)
                            }
                        }
                        .animation(.easeOut(duration: 0.08), value: model.levels)
                        if let hint = model.hint {
                            Text(hint)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(Color(red: 1, green: 0.78, blue: 0.45))
                                .lineLimit(1)
                                .truncationMode(.tail)
                        } else if model.onDevice {
                            Text(model.onDeviceLabel)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(.white.opacity(0.7))
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        if model.isHandsFree {
                            pauseResumeButton
                        }
                    }
                    if model.hasSelectedText {
                        selectedTextBadge
                    }
                    modeBadge
                case .processing:
                    ProgressView().controlSize(.small).colorScheme(.dark)
                    Text(model.processingText).font(.system(size: 12, weight: .medium)).foregroundStyle(.white.opacity(0.85))
                case let .message(text):
                    Text(text).font(.system(size: 12, weight: .medium)).foregroundStyle(.white.opacity(0.92)).lineLimit(1)
                }
            }
            .padding(.horizontal, 16)
            .frame(height: 36)
            .background(Capsule().fill(Color(red: 0.16, green: 0.13, blue: 0.11).opacity(0.94)))
            .overlay(Capsule().strokeBorder(Color.white.opacity(0.08)))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }

    private var selectedTextBadge: some View {
        Text("With selected text")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(Color(red: 0.78, green: 0.9, blue: 1.0))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Capsule().fill(Color(red: 0.25, green: 0.52, blue: 0.95).opacity(0.26)))
            .fixedSize()
    }

    private var pauseResumeButton: some View {
        Button(action: { model.onTogglePause() }) {
            HStack(spacing: 4) {
                Image(systemName: model.isPaused ? "play.fill" : "pause.fill")
                    .font(.system(size: 9, weight: .semibold))
                if model.isPaused {
                    Text("Resume")
                        .font(.system(size: 11, weight: .medium))
                }
            }
            .foregroundStyle(model.isPaused ? Color(red: 1, green: 0.9, blue: 0.74) : .white.opacity(0.85))
            .padding(.horizontal, model.isPaused ? 9 : 7)
            .padding(.vertical, 4)
            .background(
                Capsule().fill(
                    model.isPaused
                        ? Color(red: 0.93, green: 0.42, blue: 0.24).opacity(0.35)
                        : Color.white.opacity(0.12)
                )
            )
        }
        .buttonStyle(.plain)
        .help(model.isPaused ? "Resume dictation" : "Pause dictation")
        .accessibilityLabel(model.isPaused ? "Resume dictation" : "Pause dictation")
        .fixedSize()
    }

    private var modeBadge: some View {
        Button(action: { model.onCycleMode() }) {
            Text(model.mode.title)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(model.isModeOverride ? Color(red: 1, green: 0.85, blue: 0.72) : .white.opacity(0.78))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(
                    Capsule().fill(
                        model.isModeOverride
                            ? Color(red: 0.93, green: 0.42, blue: 0.24).opacity(0.32)
                            : Color.white.opacity(0.10)
                    )
                )
        }
        .buttonStyle(.plain)
        .help("Switch mode for this dictation only")
        .fixedSize()
    }

    private var liveCaptionView: some View {
        let separator = (!model.liveCommitted.isEmpty && !model.liveInterim.isEmpty) ? " " : ""
        let settled = Text(model.liveCommitted).foregroundColor(.white.opacity(0.94))
        let pending = Text(separator + model.liveInterim).foregroundColor(.white.opacity(0.5))
        return (settled + pending)
            .font(.system(size: 13, weight: .regular))
            .lineLimit(2)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}
