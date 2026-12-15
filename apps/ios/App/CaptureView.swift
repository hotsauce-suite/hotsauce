import AVFoundation
import HotsauceKit
import SwiftUI

/// The audio tap only feeds a bounded queue. A single consumer preserves frame order.
private final class AudioFeed: @unchecked Sendable {
    let converter: StreamingResampler
    let queue: AsyncThrowingStream<Data, Error>.Continuation
    init(rate: Double, queue: AsyncThrowingStream<Data, Error>.Continuation) {
        converter = StreamingResampler(inputRate: rate)
        self.queue = queue
    }
    func tap() -> AVAudioNodeTapBlock {
        { [self] buffer, _ in
            guard let data = buffer.floatChannelData else { return }
            let samples = Array(UnsafeBufferPointer(start: data[0], count: Int(buffer.frameLength)))
            let bytes = converter.process(samples)
            var frame = Data([0])
            bytes.withUnsafeBytes { frame.append(contentsOf: $0) }
            if case .dropped = queue.yield(frame) { queue.finish(throwing: URLError(.networkConnectionLost)) }
        }
    }
}

@Observable @MainActor
final class MeetingCapture {
    enum Phase { case idle, connecting, recording, saving, retry, saved }
    var phase = Phase.idle
    var problem: String?
    var lines = ""
    var partial = ""
    var started = Date()
    private let engine = AVAudioEngine()
    private var socket: URLSessionWebSocketTask?
    private var sessionID: String?
    private var observer: Task<Void,Never>?
    private var sender: Task<Void,Error>?
    private var feed: AudioFeed?
    private var activeAudio = false
    private var dismissed = false
    private struct Session: Decodable { let id: String }
    private struct Message: Decodable {
        struct Segment: Decodable { let text: String; let final: Bool }
        let type: String
        let segment: Segment?
    }

    private func receive(_ ws: URLSessionWebSocketTask) async throws -> Message {
        guard case .string(let string) = try await ws.receive() else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(Message.self, from: Data(string.utf8))
    }

    func start(api: WorkspaceClient, listener: Listener, title: String, event: CalendarItem?) async {
        guard phase == .idle, listener.canOpenVoiceNote else { return }
        phase = .connecting
        problem = nil
        if listener.status == .ready { listener.stop() }
        listener.meetingActive = true
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "Allow microphone access in iPhone Settings to record."
            listener.meetingActive = false
            phase = .idle
            return
        }
        do {
            var fields = ["title": title, "tz":TimeZone.current.identifier]
            fields["calendarEventId"] = event?.id
            let data = try await api.write(["meetings","sessions"], fields: fields)
            let id = try JSONDecoder().decode(Session.self, from: data).id
            sessionID = id
            var parts = URLComponents(url: api.server, resolvingAgainstBaseURL: false)
            parts?.scheme = api.server.scheme == "https" ? "wss" : "ws"
            guard let origin = parts?.url else { throw URLError(.badURL) }
            let address = origin.appending(path: "ws/meetings").appending(component: id)
            let ws = URLSession.shared.webSocketTask(with: URLRequest(url: address, timeoutInterval: 20))
            socket = ws
            ws.resume()
            try await ws.send(.string(api.socketAuth()))
            guard try await receive(ws).type == "ready",
                  !dismissed, UIApplication.shared.applicationState == .active else { throw URLError(.cannotConnectToHost) }
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .default, options: [.allowBluetooth])
            try audio.setActive(true)
            activeAudio = true
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.channelCount > 0 && format.sampleRate > 0 else { throw URLError(.cannotDecodeContentData) }
            let (stream, pipe) = AsyncThrowingStream<Data, Error>.makeStream(of: Data.self, throwing: Error.self, bufferingPolicy: .bufferingOldest(100))
            let source = AudioFeed(rate: format.sampleRate, queue: pipe)
            feed = source
            input.installTap(onBus: 0, bufferSize: 2048, format: format, block: source.tap())
            try engine.start()
            started = Date()
            phase = .recording
            sender = Task<Void, Error> {
                do {
                    for try await frame in stream { try await ws.send(.data(frame)) }
                } catch {
                    ws.cancel(with: .goingAway, reason: nil)
                    throw error
                }
            }
            observer = Task { [weak self] in
                guard let self else { return }
                do {
                    while phase == .recording {
                        let message = try await receive(ws)
                        if message.type == "error" { throw URLError(.badServerResponse) }
                        if let segment = message.segment {
                            if segment.final {
                                lines += segment.text + "\n"
                                partial = ""
                            } else { partial = segment.text }
                        }
                    }
                } catch {
                    guard phase == .recording else { return }
                    problem = "Audio interrupted. Saving what reached the server."
                    await finish(api: api, listener: listener)
                }
            }
        } catch {
            problem = "Couldn’t start recording. Check your microphone, connection and transcription settings."
            if sessionID != nil { await finish(api: api, listener: listener) }
            else { listener.meetingActive = false; phase = .idle }
        }
    }

    func disappear(api: WorkspaceClient, listener: Listener) {
        dismissed = true
        if phase == .recording { Task { await finish(api: api, listener: listener) } }
    }

    func finish(api: WorkspaceClient, listener: Listener) async {
        guard let id = sessionID, phase != .saving, phase != .saved else { return }
        phase = .saving
        if feed != nil { engine.inputNode.removeTap(onBus: 0) }
        engine.stop()
        feed?.queue.finish()
        feed = nil
        if activeAudio {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            activeAudio = false
        }
        listener.meetingActive = false
        do {
            try await sender?.value
            if let socket {
                try await withCheckedThrowingContinuation { (result: CheckedContinuation<Void, Error>) in
                    socket.sendPing { error in
                        if let error { result.resume(throwing: error) }
                        else { result.resume() }
                    }
                }
            }
        } catch { problem = "Some audio may be missing. Review the saved transcript." }
        observer?.cancel()
        socket?.cancel(with: .normalClosure, reason: nil)
        observer = nil
        sender = nil
        socket = nil
        do {
            try await api.write(["meetings","sessions",id,"stop"])
            phase = .saved
        } catch {
            problem = "The microphone is off. Couldn’t confirm the save. Retry when connected."
            phase = .retry
        }
    }
}

struct CaptureView: View {
    let api: WorkspaceClient
    let event: CalendarItem?
    @Environment(Listener.self) private var listener
    @Environment(\.dismiss) private var dismiss
    @State private var capture = MeetingCapture()
    @State private var title = ""
    @State private var consent = false
    private var locked: Bool { [.connecting,.recording,.saving].contains(capture.phase) }

    var body: some View {
        NavigationStack {
            Form {
                if capture.phase == .idle {
                    TextField("Meeting title", text: $title)
                    Text("Records this phone’s microphone and streams audio to your workspace for transcription. Your workspace’s audio retention settings apply. It doesn’t record other apps’ call audio.")
                    Toggle("Everyone agreed to recording", isOn: $consent)
                    if !listener.canOpenVoiceNote { Text("Finish keyboard dictation first.") }
                    Button("Start recording") {
                        Task { await capture.start(api: api, listener: listener, title: title, event: event) }
                    }.disabled(!consent || !listener.canOpenVoiceNote || title.trimmingCharacters(in: .whitespaces).isEmpty || title.count > 200)
                } else if capture.phase == .recording {
                    HStack {
                        Label("Recording", systemImage: "record.circle").foregroundStyle(.red)
                        Spacer()
                        Text(capture.started, style: .timer).monospacedDigit()
                    }
                    Button("Stop and save", role: .destructive) { stop() }
                } else if capture.phase == .saved {
                    Label("Meeting saved", systemImage: "checkmark.circle")
                } else if capture.phase == .retry {
                    Button("Retry save") { stop() }
                } else { ProgressView(capture.phase == .saving ? "Saving meeting…" : "Connecting…") }
                if let problem = capture.problem { Text(problem).foregroundStyle(.secondary) }
                if !capture.lines.isEmpty || !capture.partial.isEmpty {
                    Section("Transcript") { Text(capture.lines + capture.partial).textSelection(.enabled) }
                }
            }
            .navigationTitle("Record meeting")
            .toolbar { Button("Done") { dismiss() }.disabled(locked) }
        }
        .interactiveDismissDisabled(locked)
        .onAppear { title = event?.title ?? "" }
        .onDisappear { capture.disappear(api: api, listener: listener) }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
            if capture.phase == .recording { stop() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .AVAudioEngineConfigurationChange)) { _ in
            if capture.phase == .recording { stop() }
        }
    }

    private func stop() {
        Task { await capture.finish(api: api, listener: listener) }
    }
}
