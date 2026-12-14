import AuthenticationServices
import HotsauceKit
import SwiftUI

/// The app's one screen: connect, then listen for the keyboard, set it up, and see recent
/// dictations. Labels match docs/ui-guide/phone.md.
struct HomeView: View {
    @Environment(Account.self) private var account
    @Environment(Listener.self) private var listener

    var body: some View {
        NavigationStack {
            Group {
                if account.isConnected {
                    ConnectedView()
                } else {
                    ConnectView()
                }
            }
            .navigationTitle(account.isConnected ? account.product : "Hotsauce")
        }
        .tint(Color(red: 0.66, green: 0.31, blue: 0.15))
        .onAppear {
            listener.onKeyRefused = {
                account.forget()
                listener.forgetAccount(reason: "This iPhone was disconnected. Connect again to dictate.")
            }
        }
    }
}

struct ConnectView: View {
    @Environment(Account.self) private var account
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var address = ""
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                Text("Dictate anywhere you type on this iPhone, written up by your team’s Hotsauce.")
            }
            Section {
                TextField("hotsauce.example.com", text: $address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { Task { await connect() } }
                Button {
                    Task { await connect() }
                } label: {
                    if busy { ProgressView() } else { Text("Connect") }
                }
                .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty)
            } header: {
                Text("Your Hotsauce address")
            } footer: {
                Text("The address you open Hotsauce at in your browser. You’ll sign in there and allow this iPhone to dictate.")
            }
            if let problem {
                Section { Text(problem).foregroundStyle(.red) }
            }
        }
    }

    private func connect() async {
        guard !busy else { return }
        problem = nil
        guard let server = Server.origin(address) else {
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
                using: Server.connectURL(server, state: state),
                callbackURLScheme: ConnectCallback.scheme,
                preferredBrowserSession: .shared
            )
            switch ConnectCallback.parse(callback, expecting: state) {
            case let .connected(token):
                account.connect(server: server, product: health.product, key: token)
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
                Text("While Hotsauce is listening, the keyboard’s mic key dictates straight away. It stops after five minutes without dictating; tapping the mic key opens Hotsauce again.")
            }

            if let server = account.server {
                Section {
                    Button {
                        // Give the browser the microphone without interrupting an active dictation.
                        if listener.status == .ready { listener.stop() }
                        openURL(WorkspaceAction.voiceNote.url(on: server))
                    } label: {
                        Label("Voice note", systemImage: "waveform")
                    }
                    .disabled(listener.starting || listener.status == .recording || listener.status == .working)
                    Link(destination: WorkspaceAction.newTask.url(on: server)) {
                        Label("New task", systemImage: "checkmark.circle")
                    }
                    Link(destination: WorkspaceAction.saveLink.url(on: server)) {
                        Label("Save link", systemImage: "link")
                    }
                    Link(destination: WorkspaceAction.today.url(on: server)) {
                        Label("Today", systemImage: "calendar")
                    }
                } header: {
                    Text("Workspace")
                } footer: {
                    Text("Opens in your browser. Voice note stops keyboard listening. Tap Start here to listen again.")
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
                Button("Disconnect", role: .destructive) {
                    listener.forgetAccount()
                    Task { await account.disconnect() }
                }
            } footer: {
                Text("Disconnecting removes this iPhone’s key. You can also disconnect it from Settings → Apps → iPhone dictation on the web.")
            }
        }
        .task { await start() }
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
