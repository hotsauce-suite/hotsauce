import HotsauceKit
import SwiftUI

@main
struct HotsauceApp: App {
    @State private var account = Account()
    @State private var listener = Listener()

    var body: some Scene {
        WindowGroup {
            HomeView()
                .environment(account)
                .environment(listener)
                .onOpenURL { url in
                    // The keyboard opens hotsauce://dictate when the app isn't listening for it.
                    guard url.scheme == ConnectCallback.scheme, url.host == "dictate" else { return }
                    listener.openedFromKeyboard = true
                    if let key = account.key, let server = account.server {
                        Task { await listener.start(server: server, key: key) }
                    }
                }
        }
    }
}
