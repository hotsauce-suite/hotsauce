import SwiftUI
import HotsauceKit

struct CalendarItem: Decodable, Hashable {
    let id, title, start: String
    let meetLink: String?
    var time: String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: start)?.formatted(date: .abbreviated, time: .shortened) ?? start
    }
}

struct MeetingHistory: View {
    let api: WorkspaceClient
    var person: String? = nil
    struct Past: Decodable, Hashable {
        let title, space, path, date: String
        let hasTranscript: Bool
    }
    @State private var past: [Past] = []
    @State private var upcoming: [CalendarItem] = []
    @State private var query = ""
    @State private var problem: String?
    @State private var calendarProblem: String?
    @State private var loading = true
    @State private var showRecording = false
    @State private var showVoiceNote = false

    var body: some View {
        List {
            if loading { ProgressView() }
            if person == nil {
                Section("Next 24 hours") {
                    if let calendarProblem { Text(calendarProblem).foregroundStyle(.secondary) }
                    else if upcoming.isEmpty && !loading { Text("No upcoming meetings").foregroundStyle(.secondary) }
                    ForEach(upcoming.filter { matches($0.title) }, id: \.self) { event in
                        NavigationLink {
                            EventPrep(api: api, event: event)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(event.title).font(.headline)
                                Text(event.time).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            Section("Saved meetings") {
                if let problem { Text(problem) }
                else if past.isEmpty && !loading { Text("No saved meetings") }
                ForEach(past.filter { matches($0.title) }, id: \.self) { meeting in
                    NavigationLink {
                        List {
                            NavigationLink("Meeting notes") {
                                FileReader(api: api, space: meeting.space, path: meeting.path, title: meeting.title)
                            }
                            if meeting.hasTranscript {
                                NavigationLink("Transcript") {
                                    FileReader(api: api, space: meeting.space, path: meeting.path, title: "Transcript", transcript: true)
                                }
                            }
                        }.navigationTitle(meeting.title)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(meeting.title).font(.headline)
                            Text("\(meeting.date.prefix(10)) · \(meeting.space)").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Meetings").searchable(text: $query)
        .toolbar {
            if person == nil {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button { showVoiceNote = true } label: { Label("Voice note", systemImage: "waveform") }
                    Button { showRecording = true } label: { Label("Record meeting", systemImage: "mic.circle") }
                }
            }
        }
        .sheet(isPresented: $showRecording, onDismiss: { Task { await load() } }) { CaptureView(api: api, mode: .meeting(nil)) }
        .sheet(isPresented: $showVoiceNote, onDismiss: { Task { await load() } }) { CaptureView(api: api, mode: .voiceNote) }
        .task { await load() }.refreshable { await load() }
    }

    private func matches(_ title: String) -> Bool { query.isEmpty || title.localizedCaseInsensitiveContains(query) }

    private func load() async {
        defer { loading = false }
        if person == nil {
            do {
                upcoming = try await api.read(["calendar","upcoming"])
                calendarProblem = nil
            } catch { calendarProblem = "Calendar unavailable. Pull down to retry." }
        }
        do {
            past = try await api.read(["meetings"], person.map { ["person":$0] } ?? [:])
            problem = nil
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}

struct EventPrep: View {
    let api: WorkspaceClient
    let event: CalendarItem
    struct Prep: Decodable {
        struct Guest: Decodable, Hashable { let email: String; let name, company, about: String? }
        struct Previous: Decodable, Hashable { let title, space, path: String; let decisions: [String] }
        struct FollowUp: Decodable, Hashable { let title: String }
        struct Action: Decodable, Hashable { let text: String }
        let guests: [Guest]
        let meetings: [Previous]
        let tasks: [FollowUp]
        let actionItems: [Action]
    }
    @State private var prep: Prep?
    @State private var problem: String?
    @State private var record = false
    var body: some View {
        List {
            Section {
                Text(event.time)
                if let link = event.meetLink, let url = URL(string: link), url.scheme == "https" {
                    Link("Join meeting", destination: url)
                }
                Button("Record in person") { record = true }
            }
            if let prep {
                Section("Guests") {
                    ForEach(prep.guests, id: \.self) { guest in
                        NavigationLink {
                            MeetingHistory(api: api, person: guest.email)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(guest.name.nonempty ?? guest.email).font(.headline)
                                if let company = guest.company.nonempty { Text(company).font(.caption) }
                                if let about = guest.about.nonempty { Text(about).font(.subheadline) }
                            }
                        }
                    }
                }
                if !prep.tasks.isEmpty || !prep.actionItems.isEmpty {
                    Section("Follow up") {
                        ForEach(Array(prep.tasks.enumerated()), id: \.offset) { _, item in Text(item.title) }
                        ForEach(Array(prep.actionItems.enumerated()), id: \.offset) { _, item in Text(item.text) }
                    }
                }
                if !prep.meetings.isEmpty {
                    Section("Related meetings") {
                        ForEach(prep.meetings, id: \.self) { m in
                            NavigationLink {
                                FileReader(api: api, space: m.space, path: m.path, title: m.title)
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(m.title).font(.headline)
                                    if let decision = m.decisions.first { Text(decision).font(.subheadline) }
                                }
                            }
                        }
                    }
                }
            } else if let problem { Text(problem) } else { ProgressView() }
        }
        .navigationTitle(event.title).navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $record) { CaptureView(api: api, event: event) }
        .task {
            do { prep = try await api.read(["calendar","prep"],["event":event.id,"at":event.start]) }
            catch { problem = error.localizedDescription }
        }
    }
}
