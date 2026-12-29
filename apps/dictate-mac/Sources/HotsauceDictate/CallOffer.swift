import AppKit
import DictateCore
import SwiftUI

/// Floating dark card at the top right of the screen (docs/PLAN-granola-calls.md): shown both
/// proactively a minute before a calendar meeting ("Join & take notes" + subtle "Notes only") and
/// retroactively when a call starts ("Meeting detected · Take notes"). Never takes focus from the
/// active app, and leaves by itself after a while or when dismissed/replaced. Nothing records until
/// a button is pressed.
@MainActor
final class CallOffer {
    /// One of several meetings on a card that asks which one (docs/PLAN-right-meeting.md).
    struct Choice {
        let title: String
        let detail: String
        let label: String
        let action: () -> Void
        /// Takes notes without opening the call, for joining another way; nil when there is no link.
        var notesOnly: (() -> Void)?
    }

    final class Model: ObservableObject {
        /// The meetings to pick from; empty on a card about one thing.
        @Published var choices: [Choice] = []
        @Published var title = "Meeting detected"
        @Published var subtitle = ""
        /// The meeting's prep in one line, when available (PLAN-meeting-prep R11).
        @Published var detail: String?
        @Published var primaryLabel = "Take notes"
        @Published var secondaryLabel: String?
    }

    private let model = Model()
    private let panel: NSPanel
    private var hideWork: DispatchWorkItem?
    private var currentTag: String?
    private var primaryAction: () -> Void = {}
    private var secondaryAction: (() -> Void)?
    /// How long an active-call card stays when nobody touches it.
    nonisolated static let showFor: TimeInterval = 90
    /// How long a proactive 1-minute-before reminder card stays (covers start time + grace).
    nonisolated static let reminderShowFor: TimeInterval = 180

    /// Whether the card is on screen (for the probe and tests).
    var isShowing: Bool { panel.isVisible }

    func isShowing(tag: String) -> Bool { panel.isVisible && currentTag == tag }

    /// What a card says about meetings that don't fit on it.
    nonisolated static func unlisted(_ count: Int) -> String { count > 0 ? " (\(count) more not shown)" : "" }

    init() {
        panel = OfferPanel(
            contentRect: NSRect(x: 0, y: 0, width: 356, height: 80),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        panel.isFloatingPanel = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        // ⌘Q (soft quit) and Paste hide the whole app, and a hidden app's windows stay hidden even
        // after `orderFrontRegardless`: the reminder was "shown" where nobody could see it
        // (Dec 18). The card must appear whether or not the app is hidden.
        panel.canHide = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = false
        let view = CallOfferView(
            model: model,
            primaryAction: { [weak self] in
                guard let self else { return }
                // hide() clears the actions, so keep it first.
                let action = self.primaryAction
                self.hide()
                action()
            },
            secondaryAction: { [weak self] in
                guard let self, let action = self.secondaryAction else { return }
                self.hide()
                action()
            },
            choose: { [weak self] action in
                self?.hide()
                action()
            },
            dismiss: { [weak self] in self?.hide() }
        )
        panel.contentView = FirstClickHostingView(rootView: view)
    }

    /// Shows (or updates in place) the floating card at top right, with optional prep detail and
    /// subtle secondary action.
    func show(
        title: String,
        subtitle: String,
        detail: String? = nil,
        primaryLabel: String = "Take notes",
        secondaryLabel: String? = nil,
        showFor duration: TimeInterval = CallOffer.showFor,
        tag: String? = nil,
        primaryAction: @escaping () -> Void,
        secondaryAction: (() -> Void)? = nil
    ) {
        model.choices = []
        model.title = title
        model.subtitle = subtitle
        model.detail = detail?.isEmpty == false ? detail : nil
        model.primaryLabel = primaryLabel
        model.secondaryLabel = secondaryLabel?.isEmpty == false ? secondaryLabel : nil
        currentTag = tag
        let cardWidth: CGFloat = model.secondaryLabel == nil ? 340 : 404
        let cardHeight: CGFloat = model.detail == nil
            ? (model.secondaryLabel == nil ? 64 : 80)
            : (model.secondaryLabel == nil ? 100 : 106)
        panel.setContentSize(NSSize(width: cardWidth + 16, height: cardHeight + 16))
        self.primaryAction = primaryAction
        self.secondaryAction = secondaryAction
        present(for: duration)
    }

    /// Shows the card as a question: a row and a button per choice, and nothing picked for the
    /// member.
    func choose(title: String, subtitle: String, choices: [Choice], showFor duration: TimeInterval, tag: String) {
        model.title = title
        model.subtitle = subtitle
        model.detail = nil
        model.secondaryLabel = nil
        model.choices = Array(choices.prefix(Self.mostChoices))
        currentTag = tag
        primaryAction = {}
        secondaryAction = nil
        panel.setContentSize(NSSize(width: Self.choiceWidth + 16, height: Self.choiceHeight(model.choices.count) + 16))
        present(for: duration)
    }

    nonisolated static let mostChoices = 6
    nonisolated static let choiceWidth: CGFloat = 440
    nonisolated static func choiceHeight(_ count: Int) -> CGFloat { 58 + CGFloat(count) * 42 }

    private func present(for duration: TimeInterval) {
        hideWork?.cancel()
        position()
        panel.orderFrontRegardless()
        let work = DispatchWorkItem { [weak self] in self?.hide() }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: work)
    }

    /// Hides the card unconditionally (`tag == nil`) or only when it carries `tag`.
    func hide(ifTag tag: String? = nil) {
        if let tag, !OfferTag.shouldHide(current: currentTag, requested: tag) { return }
        hideWork?.cancel()
        hideWork = nil
        currentTag = nil
        primaryAction = {}
        secondaryAction = nil
        panel.orderOut(nil)
    }

    /// Top right of the screen the pointer is on, under the menu bar.
    private func position() {
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return }
        let size = panel.frame.size
        panel.setFrameOrigin(NSPoint(x: visible.maxX - size.width - 4, y: visible.maxY - size.height - 2))
    }
}

/// Never key or main, so the card can't take focus from the call.
private final class OfferPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// The first click reaches the button although the panel never becomes key and the app isn't
/// active (as `PreviewButton` in Screenshots).
private final class FirstClickHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private struct CallOfferView: View {
    @ObservedObject var model: CallOffer.Model
    let primaryAction: () -> Void
    let secondaryAction: () -> Void
    let choose: (@escaping () -> Void) -> Void
    let dismiss: () -> Void

    private var cardWidth: CGFloat {
        guard model.choices.isEmpty else { return CallOffer.choiceWidth }
        return model.secondaryLabel == nil ? 340 : 404
    }
    private var cardHeight: CGFloat {
        guard model.choices.isEmpty else { return CallOffer.choiceHeight(model.choices.count) }
        return model.detail == nil
            ? (model.secondaryLabel == nil ? 64 : 80)
            : (model.secondaryLabel == nil ? 100 : 106)
    }

    var body: some View {
        Group {
            if model.choices.isEmpty { single } else { list }
        }
        .padding(.leading, 16)
        .padding(.trailing, 12)
        .frame(width: cardWidth, height: cardHeight)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color(red: 0.16, green: 0.13, blue: 0.11).opacity(0.96)))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.white.opacity(0.08)))
        .overlay(alignment: .topLeading) {
            // Close. Always shown: hover isn't tracked reliably in an inactive app's panel.
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(.white.opacity(0.8))
                    .frame(width: 18, height: 18)
                    .background(Circle().fill(Color(white: 0.3)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
            .offset(x: -6, y: -6)
        }
        .padding(8)
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(model.title)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
            Text(model.subtitle)
                .font(.system(size: 12))
                .foregroundStyle(.white.opacity(0.6))
                .lineLimit(1)
                .padding(.bottom, 4)
            ForEach(Array(model.choices.enumerated()), id: \.offset) { index, choice in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(choice.title)
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        Text(choice.detail)
                            .font(.system(size: 11))
                            .foregroundStyle(.white.opacity(0.55))
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if let notesOnly = choice.notesOnly {
                        Button(action: { choose(notesOnly) }) {
                            Text("Notes only")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(.white.opacity(0.68))
                                .fixedSize()
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Notes only: \(choice.title)")
                    }
                    Button(action: { choose(choice.action) }) {
                        Text(choice.label)
                            .font(.system(size: 12, weight: .semibold))
                            .fixedSize()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 10)
                            .frame(height: 28)
                            .background(RoundedRectangle(cornerRadius: 8).fill(Color(red: 0.78, green: 0.24, blue: 0.10)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(choice.label): \(choice.title)")
                    .accessibilityIdentifier("call-offer-choice-\(index)")
                }
                .frame(height: 42)
            }
        }
    }

    private var single: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 2) {
                Text(model.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                Text(model.subtitle)
                    .font(.system(size: 12))
                    .foregroundStyle(.white.opacity(0.6))
                    .lineLimit(1)
                if let detail = model.detail {
                    Text(detail)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.white.opacity(0.85))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("call-offer-prep")
                }
            }
            Spacer(minLength: 10)
            VStack(alignment: .trailing, spacing: 4) {
                Button(action: primaryAction) {
                    HStack(spacing: 7) {
                        Image(nsImage: ProductMark.menuBarImage())
                            .renderingMode(.template)
                            .resizable()
                            .frame(width: 13, height: 15)
                        Text(model.primaryLabel)
                            .font(.system(size: 13, weight: .semibold))
                            .fixedSize()
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .frame(height: 32)
                    .background(RoundedRectangle(cornerRadius: 9).fill(Color(red: 0.78, green: 0.24, blue: 0.10)))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("call-offer-take-notes")

                if let secondary = model.secondaryLabel {
                    Button(action: secondaryAction) {
                        Text(secondary)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(.white.opacity(0.68))
                            .fixedSize()
                            .padding(.horizontal, 4)
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("call-offer-secondary")
                }
            }
        }
    }
}
