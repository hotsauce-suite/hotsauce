import AuthenticationServices
import HotsauceKit
import SwiftUI

struct HomeView: View {
    @Environment(Account.self) private var account
    @Environment(Listener.self) private var listener

    var body: some View {
        @Bindable var account = account
        TabView(selection: $account.tab) {
            NavigationStack {
                Group {
                    if let server = account.server, let key = account.workspaceKey ?? account.todayKey {
                        TodayView(client: TodayClient(server: server, key: key)).id(account.workspaceKey != nil)
                    } else {
                        ConnectView(today: false, workspace: true)
                    }
                }
                .navigationTitle("Today")
            }
            .tabItem { Label("Today", systemImage: "calendar") }
            .tag(Account.Tab.today)

            NavigationStack {
                if let api = account.workspace { MeetingHistory(api: api) }
                else { ConnectView(today: false, workspace: true).navigationTitle("Meetings") }
            }.tabItem { Label("Meetings", systemImage: "person.2") }.tag(Account.Tab.meetings)
            NavigationStack {
                if let api = account.workspace { WorkspaceEntries(api: api, tasks: true) }
                else { ConnectView(today: false, workspace: true).navigationTitle("Tasks") }
            }.tabItem { Label("Tasks", systemImage: "checklist") }.tag(Account.Tab.tasks)
            NavigationStack {
                if let api = account.workspace { WorkspaceEntries(api: api, tasks: false) }
                else { ConnectView(today: false, workspace: true).navigationTitle("Notes") }
            }.tabItem { Label("Notes", systemImage: "note.text") }.tag(Account.Tab.notes)
            NavigationStack { MoreView() }
                .tabItem { Label("More", systemImage: "ellipsis") }.tag(Account.Tab.dictate)
        }
        .onChange(of: PushCenter.shared.destination, initial: true) { _, target in
            guard let target else { return }
            account.tab = target == "meetings" ? .meetings : .today
            PushCenter.shared.destination = nil
        }
        .onChange(of: account.workspaceKey, initial: true) { _, _ in
            if let api = account.workspace { PushCenter.shared.resume(api) }
        }
        .tint(Color(red: 0.66, green: 0.31, blue: 0.15))
        .onAppear {
            listener.onKeyRefused = {
                account.forget()
                listener.forgetAccount(reason: "This iPhone was disconnected. Connect again to dictate.")
            }
        }
        .sheet(isPresented: $account.voiceNote) {
            if let api = account.workspace {
                CaptureView(api: api, mode: .voiceNote)
            }
        }
    }
}

struct ConnectView: View {
    let today: Bool
    var workspace = false
    @Environment(Account.self) private var account
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var address = ""
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                Text(workspace ? "Connect your workspace to see meetings, record in person, manage tasks and notes, and search your files." : today ? "See your next meeting and check off tasks due today. You can set up the keyboard separately." : "Dictate anywhere you type on this iPhone, written up by your team’s Hotsauce.")
            }
            Section {
                if account.hasServer {
                    LabeledContent("Server", value: account.server?.host ?? "")
                } else {
                    TextField("hotsauce.example.com", text: $address)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .onSubmit { Task { await connect() } }
                }
                Button {
                    Task { await connect() }
                } label: {
                    if busy { ProgressView() } else { Text("Connect") }
                }
                .disabled(busy || (!account.hasServer && address.trimmingCharacters(in: .whitespaces).isEmpty))
            } header: {
                Text("Your Hotsauce address")
            } footer: {
                Text(workspace ? "You’ll review access before connecting. Dictation and alerts are optional." : today ? "Sign in to your workspace and approve Today on this phone." : "The address you open Hotsauce at in your browser. You’ll sign in there and allow this iPhone to dictate.")
            }
            if let problem {
                Section { Text(problem).foregroundStyle(.red) }
            }
        }
    }

    private func connect() async {
        guard !busy else { return }
        problem = nil
        guard let server = account.hasServer ? account.server : Server.origin(address) else {
            problem = "That doesn’t look like a Hotsauce address. Try the one in your browser, like hotsauce.example.com."
            return
        }
        busy = true
        defer { busy = false }
        let health: Server.Health
        do {
            let (data, response) = try await URLSession.shared.data(from: Server.healthURL(server))
            guard (response as? HTTPURLResponse)?.statusCode == 200, let found = Server.health(data) else {
                problem = "\(server.host ?? "That address") isn’t a Hotsauce server."
                return
            }
            health = found
        } catch {
            problem = "Couldn’t reach \(server.host ?? "that address"). Check the address and your connection."
            return
        }
        let state = ConnectCallback.newState()
        do {
            let callback = try await webAuthenticationSession.authenticate(
                using: workspace ? Server.connectURL(server, state: state).appending(queryItems: [URLQueryItem(name: "view", value: "workspace")]) : Server.connectURL(server, state: state, today: today),
                callbackURLScheme: ConnectCallback.scheme,
                preferredBrowserSession: .shared
            )
            if workspace {
                guard let key = WorkspaceClient.parse(callback, state: state),
                      account.connect(server: server, product: health.product, key: key, today: false, workspace: true) else {
                    problem = "Workspace wasn’t connected. Check that the server is up to date."
                    return
                }
                return
            }
            switch ConnectCallback.parse(callback, expecting: state, today: today) {
            case let .connected(token):
                if !account.connect(server: server, product: health.product, key: token, today: today) {
                    problem = "Couldn’t save the connection. Try again."
                }
            case .declined:
                problem = "Not connected. You can connect whenever you like."
            case nil:
                problem = "That didn’t work. Try again."
            }
        } catch {
            // Closing the sign-in sheet is not a problem worth a message.
            if (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin {
                problem = "Couldn’t open the sign-in page. Try again."
            }
        }
    }
}

struct ConnectedView: View {
    @Environment(Account.self) private var account
    @Environment(Listener.self) private var listener
    @Environment(\.openURL) private var openURL
    @State private var tryIt = ""
    @State private var copied: String?

    var body: some View {
        @Bindable var listener = listener
        Form {
            if listener.openedFromKeyboard, listener.status != .off {
                Section {
                    Label("Listening. Go back to where you were typing (top left) and tap the mic again.", systemImage: "arrow.uturn.left")
                }
            }
            Section {
                HStack {
                    Image(systemName: listener.status == .off ? "mic.slash" : "mic.fill")
                        .foregroundStyle(listener.status == .off ? Color.secondary : Color.accentColor)
                    Text(statusText)
                    Spacer()
                    if listener.status == .off {
                        Button("Start") { Task { await start() } }
                    } else {
                        Button("Stop") { listener.stop() }
                    }
                }
                if let problem = listener.problem {
                    Text(problem).foregroundStyle(.secondary)
                }
            } header: {
                Text("Listening")
            } footer: {
                Text("Tap Start or use the keyboard’s mic key to begin listening. It stops after five minutes without dictating; tapping the mic key opens Hotsauce again.")
            }

            if let server = account.server {
                Section {
                    Button {
                        // Give recording the microphone without interrupting an active dictation.
                        if listener.status == .ready { listener.stop() }
                        if account.workspaceKey != nil {
                            account.voiceNote = true
                        } else {
                            openURL(WorkspaceAction.voiceNote.url(on: server))
                        }
                    } label: {
                        Label("Voice note", systemImage: "waveform")
                    }
                    .disabled(!listener.canOpenVoiceNote)
                    Link(destination: WorkspaceAction.newTask.url(on: server)) {
                        Label("New task", systemImage: "checkmark.circle")
                    }
                    Link(destination: WorkspaceAction.saveLink.url(on: server)) {
                        Label("Save link", systemImage: "link")
                    }
                } header: {
                    Text("Workspace")
                } footer: {
                    Text(account.workspaceKey != nil
                        ? "Voice note records natively even with your screen locked. New task and Save link open in your browser."
                        : "Opens in your browser. Connect your workspace in More for screen-off voice notes.")
                }
            }

            Section {
                Picker("Writing", selection: $listener.choice) {
                    ForEach(CleanupChoice.allCases, id: \.self) { Text($0.title).tag($0) }
                }
            } footer: {
                Text("Clean up tidies what you said and drops the ums. Your word lists from Dictate on the web are used either way.")
            }

            Section {
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                Text("In Settings, tap Keyboards, turn on Hotsauce Dictate, then turn on Allow Full Access (the keyboard needs it to hear back from this app). In any app, hold the globe key and pick Hotsauce Dictate.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                TextField("Try it here", text: $tryIt, axis: .vertical)
                    .lineLimit(2...5)
            } header: {
                Text("Set up the keyboard")
            }

            Section {
                if listener.recent.isEmpty {
                    Text("Nothing dictated yet.").foregroundStyle(.secondary)
                }
                ForEach(listener.recent) { entry in
                    Button {
                        UIPasteboard.general.string = entry.text
                        copied = entry.id
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(entry.text).foregroundStyle(.primary).lineLimit(4)
                            Text(copied == entry.id ? "Copied" : entry.at.formatted(date: .omitted, time: .shortened))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                if !listener.recent.isEmpty {
                    Button("Clear", role: .destructive) { listener.clearHistory() }
                }
            } header: {
                Text("Recent dictations")
            } footer: {
                Text("Tap one to copy it. Kept on this iPhone only.")
            }

            Section {
                LabeledContent("Server", value: account.server?.host ?? "")
                Button("Disconnect Dictate", role: .destructive) {
                    listener.forgetAccount()
                    Task { await account.disconnect() }
                }
            } footer: {
                Text("Disconnecting removes only the dictation key. You can also disconnect it from Settings → Apps → iPhone dictation on the web.")
            }
        }
    }

    private var statusText: String {
        switch listener.status {
        case .off: "Not listening"
        case .ready: "Listening for the keyboard"
        case .recording: "Recording"
        case .working: "Writing it up"
        }
    }

    private func start() async {
        guard let server = account.server, let key = account.key else { return }
        await listener.start(server: server, key: key)
    }
}
