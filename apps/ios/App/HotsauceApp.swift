import HotsauceKit
import SwiftUI
import UserNotifications

@main
struct HotsauceApp: App {
    @UIApplicationDelegateAdaptor(ShortcutDelegate.self) private var appDelegate
    @State private var shortcuts = PendingShortcut.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var account = Account()
    @State private var listener = Listener()

    var body: some Scene {
        WindowGroup {
            HomeView()
                .environment(account)
                .environment(listener)
                .onChange(of: account.hasServer, initial: true) { _, connected in
                    UIApplication.shared.shortcutItems = connected ? [
                        shortcut(.voiceNote, "Voice note", "waveform"),
                        shortcut(.newTask, "New task", "checkmark.circle"),
                        shortcut(.saveLink, "Save link", "link"),
                        shortcut(.today, "Today", "calendar"),
                    ] : []
                }
                .onChange(of: phase, initial: true) { _, _ in openShortcut() }
                .onChange(of: shortcuts.pending, initial: true) { _, _ in openShortcut() }
                // A Voice note shortcut that arrived while listening was starting runs once it has.
                .onChange(of: listener.starting) { _, _ in openShortcut() }
                .onOpenURL { url in
                    // The keyboard opens hotsauce://dictate when the app isn't listening for it.
                    guard url.scheme == ConnectCallback.scheme, url.host == "dictate" else { return }
                    account.tab = .dictate
                    if let key = account.key, let server = account.server {
                        listener.openedFromKeyboard = true
                        Task { await listener.start(server: server, key: key) }
                    }
                }
        }
    }

    private func shortcut(_ action: WorkspaceAction, _ title: String, _ symbol: String) -> UIApplicationShortcutItem {
        UIApplicationShortcutItem(type: action.rawValue, localizedTitle: title,
                                  localizedSubtitle: nil, icon: .init(systemImageName: symbol), userInfo: nil)
    }

    private func openShortcut() {
        // Check the voice note guard before taking the shortcut: taking it first dropped it on a
        // cold start, when listening was still starting.
        guard let action = shortcuts.take(active: phase == .active, connected: account.hasServer,
                                          wait: { $0 == .voiceNote && listener.starting }),
              let server = account.server else { return }
        if action == .newTask && account.workspaceKey != nil {
            account.newTask = true
            account.tab = .tasks
            return
        }
        if action == .today {
            account.tab = .today
            return
        }
        if action == .voiceNote {
            guard listener.canOpenVoiceNote else { return }
            if listener.status == .ready { listener.stop() }
            if account.workspaceKey != nil {
                account.voiceNote = true
                return
            }
        }
        openURL(action.url(on: server))
    }
}

@MainActor
final class ShortcutDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = PushCenter.shared
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.receive(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        PushCenter.shared.failed()
    }
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        PendingShortcut.shared.pending = options.shortcutItem.flatMap { WorkspaceAction(rawValue: $0.type) }
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = ShortcutScene.self
        return configuration
    }
}

@MainActor
final class ShortcutScene: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor item: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard let action = WorkspaceAction(rawValue: item.type) else {
            completionHandler(false)
            return
        }
        PendingShortcut.shared.pending = action
        completionHandler(true)
    }
}
