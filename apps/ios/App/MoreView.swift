import HotsauceKit
import SwiftUI
import UserNotifications

@Observable @MainActor
final class PushCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushCenter()
    private var client: WorkspaceClient?
    private var generation = 0
    private let flag = "workspaceNotifications"
    var enabled = false
    var busy = false
    var message: String?
    var destination: String?

    func resume(_ api: WorkspaceClient) {
        guard UserDefaults.standard.bool(forKey: flag) else { return }
        client = api
        enabled = true
        UIApplication.shared.registerForRemoteNotifications()
    }

    func toggle(_ api: WorkspaceClient) async {
        guard !busy else { return }
        busy = true
        message = nil
        do {
            if enabled {
                try await api.write(["tokens","iphone","push"], method: "DELETE")
                reset()
                return
            }
            guard try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert,.sound]) else {
                busy = false
                message = "Allow notifications for Hotsauce in iPhone Settings."
                return
            }
            client = api
            UIApplication.shared.registerForRemoteNotifications()
        } catch { failed() }
    }

    func receive(_ token: Data) {
        guard let client else { return }
        let version = generation
        Task {
            #if DEBUG
            let sandbox = true
            #else
            let sandbox = false
            #endif
            do {
                try await client.register(device: token.map { String(format: "%02x", $0) }.joined(), sandbox: sandbox)
                guard version == generation else { return }
                enabled = true
                busy = false
                UserDefaults.standard.set(true, forKey: flag)
                message = nil
            } catch {
                if version == generation { failed() }
            }
        }
    }

    func failed() {
        busy = false
        message = "Couldn’t update alerts. Check your connection and the server’s Apple notification settings."
    }

    func reset() {
        generation += 1
        client = nil
        enabled = false
        busy = false
        message = nil
        UserDefaults.standard.removeObject(forKey: flag)
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                             withCompletionHandler completion: @escaping () -> Void) {
        let target = response.notification.request.content.userInfo["destination"] as? String
        Task { @MainActor in self.destination = target }
        completion()
    }
}

struct MoreView: View {
    @Environment(Account.self) private var account
    @State private var push = PushCenter.shared
    @State private var confirm = false
    var body: some View {
        List {
            if let api = account.workspace {
                Section {
                    NavigationLink { PeopleDirectory(api: api) } label: { Label("People", systemImage: "person.crop.circle") }
                    NavigationLink { WorkspaceSearch(api: api) } label: { Label("Search workspace", systemImage: "magnifyingglass") }
                }
                Section("Notifications") {
                    Button(push.enabled ? "Turn off alerts" : "Enable alerts") { Task { await push.toggle(api) } }
                        .disabled(push.busy)
                    if push.busy { ProgressView() }
                    if let message = push.message { Text(message).font(.footnote) }
                }
            } else {
                NavigationLink("Connect workspace") { ConnectView(today: false, workspace: true) }
            }
            Section("Keyboard") {
                NavigationLink {
                    Group {
                        if account.isConnected { ConnectedView() } else { ConnectView(today: false) }
                    }.navigationTitle("Dictate")
                } label: { Label("Dictate", systemImage: "mic") }
            }
            Section {
                if let server = account.server {
                    LabeledContent("Server", value: server.host ?? "")
                }
                if account.workspace != nil {
                    Button("Disconnect workspace", role: .destructive) { confirm = true }.disabled(push.busy)
                }
                if account.todayKey != nil {
                    Button("Disconnect Today", role: .destructive) { Task { await account.disconnect(today: true) } }
                } else if account.workspace == nil {
                    NavigationLink("Connect Today only") { ConnectView(today: true) }
                }
            } footer: {
                Text("Workspace, Today-only and keyboard permissions are separate. Disconnect all to switch servers.")
            }
        }
        .navigationTitle("More")
        .confirmationDialog("Disconnect workspace and alerts?", isPresented: $confirm) {
            Button("Disconnect", role: .destructive) { Task { await account.leaveWorkspace() } }
        }
    }
}
