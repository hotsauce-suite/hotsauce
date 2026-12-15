import HotsauceKit
import SwiftUI

struct TodayView: View {
    let client: TodayClient
    @Environment(Account.self) private var account
    @Environment(\.scenePhase) private var phase
    @State private var day: TodaySummary?
    @State private var loading = false
    @State private var completing: TodaySummary.Item?
    @State private var problem: String?
    @State private var confirmDisconnect = false

    var body: some View {
        List {
            if let problem {
                Section {
                    Text(problem).foregroundStyle(.secondary)
                    Button("Refresh") { Task { await update() } }
                }
            }
            if let day {
                Section {
                    if let meeting = day.meeting {
                        VStack(alignment: .leading, spacing: 10) {
                            if let start = meeting.starts {
                                Text(start <= Date() ? "In progress" : start.formatted(date: .omitted, time: .shortened))
                                    .font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
                            }
                            Text(meeting.title).font(.title2.bold())
                            if let link = meeting.link {
                                Link(destination: link) {
                                    Label("Join meeting", systemImage: "video.fill").frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.borderedProminent)
                            }
                        }.padding(.vertical, 6)
                    } else {
                        Text(day.calendarConnected ? "No more meetings today." : "Connect a calendar in Settings → Connections on the web.")
                            .foregroundStyle(.secondary)
                    }
                } header: {
                    HStack {
                        Text("Next meeting")
                        Spacer()
                        if let weather = day.weather {
                            Text(Measurement(value: weather.temperature, unit: UnitTemperature.celsius),
                                 format: .measurement(width: .abbreviated, usage: .weather))
                        }
                    }
                } footer: {
                    if day.meetingsLeft > 1 { Text("\(day.meetingsLeft - 1) more after this") }
                }

                Section {
                    if day.tasks.isEmpty { Text("All caught up.").foregroundStyle(.secondary) }
                    ForEach(day.tasks, id: \.self) { item in
                        Button {
                            Task { await update(completing: item) }
                        } label: {
                            HStack(spacing: 12) {
                                if completing == item { ProgressView() }
                                else { Image(systemName: "circle").font(.title2).foregroundStyle(.tint) }
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.title).foregroundStyle(.primary)
                                    if let due = item.due, String(due.prefix(10)) < day.date {
                                        Text("Overdue · \(due.prefix(10))").font(.caption).foregroundStyle(.orange)
                                    }
                                }
                            }.frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Mark complete")
                        .disabled(loading)
                    }
                } header: {
                    Text("Tasks due · \(day.tasksDue)")
                } footer: {
                    if day.tasksDue > day.tasks.count {
                        Text("Showing the first \(day.tasks.count). Complete one to see the next.")
                    }
                }
            }
        }
        .overlay { if day == nil && loading { ProgressView("Loading Today…") } }
        .toolbar {
            Menu {
                Text(account.server?.host ?? "")
                Button("Refresh") { Task { await update() } }
                if account.workspaceKey == nil {
                    Button("Disconnect Today", role: .destructive) { confirmDisconnect = true }
                } else { Button("Workspace settings") { account.tab = .dictate } }
            } label: { Label("Today settings", systemImage: "ellipsis.circle") }
            .disabled(loading)
        }
        .confirmationDialog("Disconnect Today?", isPresented: $confirmDisconnect) {
            Button("Disconnect Today", role: .destructive) {
                Task { await account.disconnect(today: true) }
            }
        }
        .refreshable { await update() }
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await update()
                do { try await Task.sleep(for: .seconds(60)) } catch { break }
            }
        }
    }

    @MainActor private func update(completing item: TodaySummary.Item? = nil) async {
        guard !loading else { return }
        loading = true
        completing = item
        problem = nil
        defer { loading = false; completing = nil }
        var saved = false
        do {
            if let item {
                try await client.complete(item)
                saved = true
                day = nil
            }
            day = try await client.load()
        } catch TodayClient.Failure.disconnected {
            if account.workspaceKey != nil { await account.leaveWorkspace() }
            else { account.forget(today: true) }
        } catch {
            if Task.isCancelled { return }
            problem = saved ? "Task completed. Refresh to see the updated list." :
                item == nil ? "Couldn’t refresh Today. Check your connection." :
                "Couldn’t confirm completion. Refresh to check the task."
        }
    }
}
