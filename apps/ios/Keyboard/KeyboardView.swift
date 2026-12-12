import SwiftUI

/// A small keyboard: a big mic key, with space, delete, return and the globe key. Labels match
/// docs/ui-guide/phone.md.
struct KeyboardView: View {
    let model: KeyboardModel
    let globe: () -> AnyView

    var body: some View {
        VStack(spacing: 10) {
            Text(caption)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 34)
                .padding(.horizontal, 12)
            HStack(spacing: 18) {
                if model.phase == .recording {
                    Key(systemImage: "xmark", label: "Cancel") { model.cancel() }
                }
                Button { model.mic() } label: {
                    ZStack {
                        Circle()
                            .fill(model.phase == .recording ? Color.red : Color(red: 0.66, green: 0.31, blue: 0.15))
                            .frame(width: 76, height: 76)
                            .scaleEffect(model.phase == .recording ? 1 + CGFloat(min(model.level * 3, 0.25)) : 1)
                            .animation(.easeOut(duration: 0.12), value: model.level)
                        if model.phase == .working {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: model.phase == .recording ? "stop.fill" : "mic.fill")
                                .font(.system(size: 30, weight: .semibold))
                                .foregroundStyle(.white)
                        }
                    }
                }
                .accessibilityLabel(model.phase == .recording ? "Stop and write it up" : "Dictate")
            }
            HStack(spacing: 8) {
                if model.showsGlobe {
                    globe().frame(width: 44, height: 42)
                }
                Key(text: "space", label: "Space", wide: true) { model.space() }
                Key(systemImage: "delete.left", label: "Delete") { model.deleteBackward() }
                Key(systemImage: "return", label: "Return") { model.newLine() }
            }
            .padding(.horizontal, 6)
        }
        .padding(.vertical, 8)
    }

    private var caption: String {
        if let message = model.message { return message }
        switch model.phase {
        case .closed: return "Tap the mic to open Hotsauce and start listening"
        case .ready: return "Tap the mic and talk"
        case .recording: return "Listening… tap to stop"
        case .working: return "Writing it up…"
        }
    }
}

private struct Key: View {
    var text: String?
    var systemImage: String?
    let label: String
    var wide = false
    let action: () -> Void

    init(text: String? = nil, systemImage: String? = nil, label: String, wide: Bool = false, action: @escaping () -> Void) {
        self.text = text
        self.systemImage = systemImage
        self.label = label
        self.wide = wide
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Group {
                if let systemImage { Image(systemName: systemImage) } else { Text(text ?? "") }
            }
            .font(.system(size: 17))
            .foregroundStyle(.primary)
            .frame(maxWidth: wide ? .infinity : 52, minHeight: 42)
            .background(RoundedRectangle(cornerRadius: 6).fill(Color(uiColor: .systemBackground).opacity(0.9)))
            .shadow(color: .black.opacity(0.25), radius: 0, y: 1)
        }
        .accessibilityLabel(label)
    }
}
