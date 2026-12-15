import SwiftUI
import HotsauceKit

struct WorkspaceDocument: Decodable {
    let content: String
}

struct FileReader: View {
    let api: WorkspaceClient
    let space: String
    let path: String
    let title: String
    var transcript = false
    @State private var text: String?
    @State private var problem: String?
    @State private var search = ""

    var body: some View {
        ScrollView {
            if let text {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ForEach(Array(text.components(separatedBy: "\n").enumerated()), id: \.offset) { _, line in
                        if !line.isEmpty && (search.isEmpty || line.localizedCaseInsensitiveContains(search)) {
                            Text((try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(line))
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }.padding().textSelection(.enabled)
            } else if let problem {
                Text(problem).padding()
            } else { ProgressView() }
        }
        .searchable(text: $search, prompt: "Find in text")
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .task { await load() }.refreshable { await load() }
    }

    private func load() async {
        do {
            var doc: WorkspaceDocument = try await api.read(["spaces",space,"file"],["path":path])
            if transcript {
                doc = try await api.read(["spaces",space,"file"],["path":MeetingText.transcript(path, note: doc.content)])
            }
            text = MeetingText.body(doc.content)
            problem = nil
        } catch { problem = error.localizedDescription }
    }
}

struct WorkspaceSearch: View {
    let api: WorkspaceClient
    struct Hit: Decodable, Hashable { let title, space, path, snippet: String }
    @State private var query = ""
    @State private var hits: [Hit] = []
    @State private var message = "Search your workspace"
    var body: some View {
        List {
            if hits.isEmpty { Text(message).foregroundStyle(.secondary) }
            ForEach(hits, id: \.self) { hit in
                NavigationLink {
                    FileReader(api: api, space: hit.space, path: hit.path, title: hit.title)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(hit.title).font(.headline)
                        Text(hit.snippet.replacingOccurrences(of: "\u{2}", with: "").replacingOccurrences(of: "\u{3}", with: ""))
                            .lineLimit(3).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
            }
        }.navigationTitle("Search").searchable(text: $query)
        .task(id: query) {
            hits = []
            let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !q.isEmpty else { message = "Search your workspace"; return }
            message = "Searching…"
            do {
                try await Task.sleep(for: .milliseconds(350))
                let results: [Hit] = try await api.read(["search"],["q":q])
                try Task.checkCancellation()
                hits = results
                message = "No results"
            } catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }
}

struct PeopleDirectory: View {
    let api: WorkspaceClient
    struct Profile: Decodable { let name, role, organization, location, linkedIn: String? }
    struct Person: Decodable {
        let email: String
        let name, inferredName, company: String?
        let meetings: Int
        let profile, inferred: Profile?
        var display: String { [profile?.name, name, inferredName].compactMap { $0 }.first { !$0.isEmpty } ?? email }
    }
    struct Page: Decodable { let people: [Person] }
    @State private var people: [Person] = []
    @State private var query = ""
    @State private var status = "Loading people…"
    var body: some View {
        List {
            if people.isEmpty { Text(status) }
            ForEach(people, id: \.email) { person in
                NavigationLink {
                    List {
                        Section {
                            Text(person.email).textSelection(.enabled)
                            if let org = person.profile?.organization.nonempty ?? person.company { Text(org) }
                            if let role = person.profile?.role.nonempty ?? person.inferred?.role.nonempty { Text(role) }
                            if let link = person.profile?.linkedIn, let url = URL(string: link), url.scheme == "https" {
                                Link("LinkedIn", destination: url)
                            }
                        }
                        Text("Meetings together · \(person.meetings)")
                        NavigationLink("Meeting history") { MeetingHistory(api: api, person: person.email) }
                    }.navigationTitle(person.display)
                } label: {
                    VStack(alignment: .leading) {
                        Text(person.display).font(.headline)
                        if person.display != person.email { Text(person.email).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }.navigationTitle("People").searchable(text: $query)
        .task(id: query) {
            do {
                if !query.isEmpty { try await Task.sleep(for: .milliseconds(300)) }
                let page: Page = try await api.read(["people"], query.isEmpty ? [:] : ["q":query])
                try Task.checkCancellation()
                people = page.people
                status = "No people found"
            } catch { if !Task.isCancelled { people = []; status = error.localizedDescription } }
        }
    }
}

extension Optional where Wrapped == String {
    var nonempty: String? { flatMap { $0.isEmpty ? nil : $0 } }
}

struct EntryRow: Decodable, Identifiable {
    let space, id, title, blobOid: String
    let body, notes, due, tz: String?
}
struct EntryPage: Decodable { let notes, tasks: [EntryRow]? }

struct WorkspaceEntries: View {
    let api: WorkspaceClient
    let tasks: Bool
    @Environment(Account.self) private var account
    @State private var rows: [EntryRow] = []
    @State private var editing: EntryRow?
    @State private var showEditor = false
    @State private var query = ""
    @State private var problem: String?
    @State private var loading = true
    @State private var busy = false
    private var route: String { tasks ? "tasks" : "notes" }

    var body: some View {
        List {
            if let problem { Text(problem).foregroundStyle(.red) }
            if loading { ProgressView() }
            else if rows.isEmpty && problem == nil { Text(tasks ? "No open tasks" : "No notes yet").foregroundStyle(.secondary) }
            ForEach(rows.filter { query.isEmpty || ($0.title + " " + ($0.body ?? $0.notes ?? "")).localizedCaseInsensitiveContains(query) }, id: \.blobOid) { row in
                HStack(spacing: 12) {
                    if tasks {
                        Button {
                            Task { await complete(row) }
                        } label: { Image(systemName: "circle").font(.title2).frame(width: 40, height: 44) }
                        .accessibilityLabel("Complete \(row.title)").disabled(busy)
                    }
                    Button { editing = row; showEditor = true } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(row.title.isEmpty ? "Untitled" : row.title).font(.headline)
                            if let detail = (tasks ? row.due : row.body).nonempty {
                                Text(detail).foregroundStyle(.secondary).font(.subheadline).lineLimit(2)
                            }
                            Text(row.space).font(.caption2).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }.foregroundStyle(.primary)
                }.buttonStyle(.borderless)
            }
        }
        .navigationTitle(tasks ? "Tasks" : "Notes").searchable(text: $query)
        .toolbar {
            Button { editing = nil; showEditor = true } label: { Label(tasks ? "New task" : "New note", systemImage: "plus") }
        }
        .task { await load() }.refreshable { await load() }
        .onChange(of: account.newTask, initial: true) { _, requested in
            if tasks && requested { account.newTask = false; editing = nil; showEditor = true }
        }
        .sheet(isPresented: $showEditor, onDismiss: { Task { await load() } }) {
            EntryEditor(api: api, tasks: tasks, row: editing)
        }
    }

    private func load() async {
        defer { loading = false }
        do {
            let page: EntryPage = try await api.read([route], tasks ? ["status":"open","mine":"true"] : [:])
            rows = (tasks ? page.tasks : page.notes) ?? []
            problem = nil
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
    private func complete(_ row: EntryRow) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.write(["tasks",row.space,row.id,"complete"], fields:["tz":row.tz ?? TimeZone.current.identifier])
            await load()
        } catch { problem = error.localizedDescription }
    }
}

struct EntryEditor: View {
    let api: WorkspaceClient
    let tasks: Bool
    let row: EntryRow?
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var details = ""
    @State private var busy = false
    @State private var problem: String?
    @State private var due = Date()
    @State private var setDate = false
    var body: some View {
        NavigationStack {
            Form {
                Section(row?.space ?? "New in your personal space") {
                    TextField("Title", text: $title)
                    TextEditor(text: $details).frame(minHeight: 160).accessibilityLabel("Details")
                }
                if tasks {
                    Toggle("Set a due date", isOn: $setDate)
                    if setDate { DatePicker("Due", selection: $due, displayedComponents: .date) }
                    else if let current = row?.due { Text("Keeping existing due date · \(current)") }
                }
                if let problem { Text(problem).foregroundStyle(.red) }
            }
            .navigationTitle(tasks ? "Task" : "Note").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(busy || (title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (tasks || details.isEmpty)))
                }
            }
        }.interactiveDismissDisabled(busy)
        .onAppear { title = row?.title ?? ""; details = row?.body ?? row?.notes ?? "" }
    }

    private func save() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        var fields = ["title":title, (tasks ? "notes" : "body"):details]
        var path = [tasks ? "tasks" : "notes"]
        if tasks {
            fields["tz"] = row?.tz ?? TimeZone.current.identifier
            if setDate {
                let f = DateFormatter()
                f.locale = Locale(identifier: "en_US_POSIX")
                f.dateFormat = "yyyy-MM-dd"
                fields["due"] = f.string(from: due)
            }
        }
        if let row { path += [row.space,row.id]; fields["baseBlobOid"] = row.blobOid }
        do {
            try await api.write(path, method: row == nil ? "POST" : "PATCH", fields: fields)
            dismiss()
        } catch { problem = error.localizedDescription }
    }
}
