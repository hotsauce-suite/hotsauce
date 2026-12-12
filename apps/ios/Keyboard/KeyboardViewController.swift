import HotsauceKit
import SwiftUI
import UIKit

/// Hotsauce Dictate, the keyboard (PLAN-iphone-dictation, slice 2). It can't use the microphone,
/// so its mic key asks the Hotsauce app to record (opening the app first when it isn't listening)
/// and types the text that comes back at the cursor.
final class KeyboardViewController: UIInputViewController {
    private let model = KeyboardModel()
    private var host: UIHostingController<KeyboardView>?

    override func viewDidLoad() {
        super.viewDidLoad()
        model.insert = { [weak self] text in self?.insert(text) }
        model.deleteBackward = { [weak self] in self?.textDocumentProxy.deleteBackward() }
        model.newLine = { [weak self] in self?.textDocumentProxy.insertText("\n") }
        model.space = { [weak self] in self?.textDocumentProxy.insertText(" ") }
        model.openApp = { [weak self] in self?.openApp() }
        let view = KeyboardView(model: model, globe: { [weak self] in self?.globeKey() ?? AnyView(EmptyView()) })
        let host = UIHostingController(rootView: view)
        host.view.backgroundColor = .clear
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(host)
        self.view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: self.view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: self.view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: self.view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: self.view.bottomAnchor),
            host.view.heightAnchor.constraint(equalToConstant: 216),
        ])
        host.didMove(toParent: self)
        self.host = host
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        model.fullAccess = hasFullAccess
        model.showsGlobe = needsInputModeSwitchKey
        model.appear()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        model.disappear()
    }

    private func insert(_ text: String) {
        let proxy = textDocumentProxy
        let fitted = SmartSpacing.fit(text, before: proxy.documentContextBeforeInput, after: proxy.documentContextAfterInput)
        guard !fitted.isEmpty else { return }
        proxy.insertText(fitted)
    }

    /// The system's switch-keyboard key, wrapped for SwiftUI.
    private func globeKey() -> AnyView {
        AnyView(GlobeKey(controller: self))
    }

    /// Opens `hotsauce://dictate`. A keyboard has no UIApplication.shared, and extension code
    /// can't call UIApplication.open, so this walks the responder chain to the application and
    /// calls `openURL:options:completionHandler:` by its selector. It works only with Allow Full
    /// Access.
    private func openApp() {
        guard let url = NSURL(string: "hotsauce://dictate") else { return }
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if current is UIApplication, current.responds(to: selector) {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void
                let open = unsafeBitCast(current.method(for: selector), to: Open.self)
                open(current, selector, url, NSDictionary(), nil)
                return
            }
            responder = current.next
        }
    }
}

/// The system globe key: tap to switch keyboards, hold for the list.
private struct GlobeKey: UIViewRepresentable {
    weak var controller: UIInputViewController?

    func makeUIView(context: Context) -> UIButton {
        let button = UIButton(type: .system)
        button.setImage(UIImage(systemName: "globe"), for: .normal)
        button.tintColor = .label
        button.accessibilityLabel = "Next keyboard"
        if let controller {
            button.addTarget(controller, action: #selector(UIInputViewController.handleInputModeList(from:with:)), for: .allTouchEvents)
        }
        return button
    }

    func updateUIView(_ uiView: UIButton, context: Context) {}
}
