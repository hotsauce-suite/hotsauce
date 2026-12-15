import AppKit
import AuthenticationServices

/// Apple's sign-in window (`ASWebAuthenticationSession`), attached to the app's window
/// (docs/PLAN-mac-sign-in-window.md). Google won't sign in inside the app's web view, but it does
/// in this window, which uses the member's browser sign-ins and closes itself when the page goes to
/// `<scheme>://auth/callback`. The callback comes back here, not through macOS, so another app that
/// registered the scheme never sees the ticket.
@MainActor
final class SignInSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let anchor: () -> NSWindow?
    private var session: ASWebAuthenticationSession?
    private var activeServer: URL?
    private var activeAnchor: NSWindow?
    /// Which start the open window belongs to: a later start or cancel invalidates earlier ones.
    private var generation = 0

    init(anchor: @escaping () -> NSWindow?) {
        self.anchor = anchor
        super.init()
    }

    /// How the window ended, for `done`.
    struct Ending: Sendable {
        var callback: URL?
        /// The member closed the window.
        var closedByMember = false
        /// macOS had no window to attach it to: use the browser instead.
        var couldNotShow = false
    }

    /// If a sign-in sheet is already open for `server`, bring its window forward instead of
    /// tearing down and restarting the sheet mid-presentation.
    func focusIfOpen(for server: URL) -> Bool {
        guard session != nil, activeServer == server else { return false }
        activeAnchor?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    /// Cancels any active sign-in window (e.g. when switching workspaces).
    func cancel() {
        generation += 1
        session?.cancel()
        session = nil
        activeServer = nil
        activeAnchor = nil
    }

    /// Opens `url` in the sign-in window; `done` gets how it ended. False when macOS wouldn't open
    /// it or no visible anchor window is available (the caller uses the browser).
    func start(
        url: URL,
        server: URL,
        callbackScheme: String,
        done: @escaping @MainActor (Ending) -> Void
    ) -> Bool {
        guard let window = anchor(), window.isVisible else { return false }
        cancel()
        let mine = generation
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callback, error in
            let code = (error as? ASWebAuthenticationSessionError)?.code
            let ending = Ending(
                callback: callback,
                closedByMember: code == .canceledLogin,
                couldNotShow: code == .presentationContextInvalid || code == .presentationContextNotProvided
            )
            Task { @MainActor [weak self] in
                // An earlier window cancelled by a newer start or workspace switch: ignore it.
                guard let self, self.generation == mine else { return }
                self.session = nil
                self.activeServer = nil
                self.activeAnchor = nil
                done(ending)
            }
        }
        session.presentationContextProvider = self
        // Share the browser's sign-ins, so a member already signed in to Google clicks once.
        session.prefersEphemeralWebBrowserSession = false
        self.session = session
        self.activeServer = server
        self.activeAnchor = window
        guard session.start() else {
            self.session = nil
            self.activeServer = nil
            self.activeAnchor = nil
            return false
        }
        return true
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            if let activeAnchor, activeAnchor.isVisible { return activeAnchor }
            if let window = anchor(), window.isVisible { return window }
            return activeAnchor ?? NSWindow()
        }
    }
}
