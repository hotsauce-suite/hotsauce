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
    /// Which start the open window belongs to: a later start cancels the earlier one.
    private var generation = 0

    init(anchor: @escaping () -> NSWindow?) {
        self.anchor = anchor
        super.init()
    }

    /// Opens `url` in the sign-in window; `done` gets the callback, or nil and whether the member
    /// closed the window. False when macOS wouldn't open it (the caller uses the browser).
    func start(url: URL, callbackScheme: String, done: @escaping (_ callback: URL?, _ closedByMember: Bool) -> Void) -> Bool {
        session?.cancel()
        generation += 1
        let mine = generation
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callback, error in
            let closed = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    // An earlier window cancelled by a newer start: the newer one decides.
                    guard let self, self.generation == mine else { return }
                    self.session = nil
                    done(callback, closed)
                }
            }
        }
        session.presentationContextProvider = self
        // Share the browser's sign-ins, so a member already signed in to Google clicks once.
        session.prefersEphemeralWebBrowserSession = false
        self.session = session
        guard session.start() else {
            self.session = nil
            return false
        }
        return true
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { anchor() ?? NSWindow() }
    }
}
