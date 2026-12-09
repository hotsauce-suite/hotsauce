import DictateCore
import Foundation

/// The offline speech model on this Mac (docs/PLAN-offline-speech-model.md): its download state
/// for Dictate → Models, and where it lives. The checking and installing is DictateCore's
/// SpeechModelInstaller; this adds URLSession and the state the page reads.
@MainActor
final class SpeechModelStore {
    static let shared = SpeechModelStore()

    private let installer: SpeechModelInstaller
    private(set) var state: SpeechModelState
    /// Told whenever the state changes (the model can be warmed once it's installed).
    var onChange: ((SpeechModelState) -> Void)?
    /// Posted on the main thread whenever the state changes, for any screen that shows it
    /// (first-run setup's offer, R13).
    static let changed = Notification.Name("HotsauceSpeechModelChanged")

    static var appleSilicon: Bool {
        #if arch(arm64)
            true
        #else
            // An Intel build running under Rosetta still counts as Intel here: no Neural Engine.
            false
        #endif
    }

    private init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let base = support.appendingPathComponent("Hotsauce/SpeechModels", isDirectory: true)
        installer = SpeechModelInstaller(base: base, fetch: Self.fetch)
        if !Self.appleSilicon {
            state = .unsupported
        } else {
            state = installer.isInstalled ? .installed : .absent
        }
    }

    /// The installed model's folder, or nil (R3, R4).
    var installedFolder: URL? {
        Self.appleSilicon && installer.isInstalled ? installer.folder : nil
    }

    var engine: OfflineEngine {
        OfflineEngine.choose(modelInstalled: installer.isInstalled, appleSilicon: Self.appleSilicon)
    }

    /// Does what the page asked and then answers (R6): Remove and Cancel are finished before the
    /// answer, so the page never shows a model that's gone; a download is under way.
    func handle(_ request: SpeechModelBridge.Request) async {
        guard state != .unsupported else { return }
        switch request {
        case .get: break
        case .download: download()
        case .cancel:
            downloading?.cancel()
            downloading = nil
            await installer.cancel()
            set(.absent)
        case .remove:
            downloading?.cancel()
            downloading = nil
            await installer.remove()
            await CohereSpeech.shared.unload()
            set(.absent)
        }
    }

    private var downloading: Task<Void, Never>?
    /// Which download a progress report belongs to: one from an ended download is dropped.
    private var downloadID = 0

    private func download() {
        if downloading != nil || state == .installed { return }
        downloadID += 1
        let id = downloadID
        set(.downloading(received: 0, total: OfflineSpeechModel.totalBytes))
        let installer = installer
        downloading = Task {
            do {
                try await installer.download { received, total in
                    Task { @MainActor in
                        let store = SpeechModelStore.shared
                        guard store.downloadID == id, case .downloading = store.state else { return }
                        store.set(.downloading(received: received, total: total))
                    }
                }
                self.finish(id, .installed)
            } catch is CancellationError {
                self.finish(id, .absent)
            } catch let error as URLError where error.code == .cancelled {
                self.finish(id, .absent)
            } catch {
                self.finish(id, .failed((error as? LocalizedError)?.errorDescription ?? error.localizedDescription))
            }
        }
    }

    private func finish(_ id: Int, _ next: SpeechModelState) {
        guard id == downloadID else { return }
        downloading = nil
        downloadID += 1
        set(next)
    }

    private func set(_ next: SpeechModelState) {
        guard next != state else { return }
        state = next
        onChange?(next)
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    /// One file to `to`, with progress as it arrives. Anything but a 200 is an error; cancelling
    /// the task cancels the transfer.
    nonisolated static func fetch(_ from: URL, _ to: URL, _ progress: @escaping @Sendable (Int64) -> Void) async throws {
        var request = URLRequest(url: from)
        request.timeoutInterval = 60
        let fetcher = FileFetcher(to: to, progress: progress)
        try await fetcher.run(request)
    }
}

/// A download task on its own session, so its delegate hears every chunk (the async
/// `download(for:delegate:)` doesn't report bytes as they arrive).
private final class FileFetcher: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let to: URL
    private let progress: @Sendable (Int64) -> Void
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Void, Error>?
    private var moveError: Error?
    private var task: URLSessionDownloadTask?

    init(to: URL, progress: @escaping @Sendable (Int64) -> Void) {
        self.to = to
        self.progress = progress
    }

    func run(_ request: URLRequest) async throws {
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                lock.lock()
                self.continuation = continuation
                let task = session.downloadTask(with: request)
                self.task = task
                lock.unlock()
                task.resume()
                // Cancelled before the task existed: onCancel had nothing to stop.
                if Task.isCancelled { task.cancel() }
            }
        } onCancel: {
            lock.lock()
            let task = self.task
            lock.unlock()
            task?.cancel()
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        progress(totalBytesWritten)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The file is gone once this returns: move it now.
        do {
            guard (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            try? FileManager.default.removeItem(at: to)
            try FileManager.default.moveItem(at: location, to: to)
        } catch {
            lock.lock()
            moveError = error
            lock.unlock()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let continuation = self.continuation
        self.continuation = nil
        let failure = error ?? moveError
        lock.unlock()
        if let failure { continuation?.resume(throwing: failure) } else { continuation?.resume() }
    }
}

/// `HotsauceDictate --download-speech-model <folder>`: downloads and checks the model exactly as
/// Dictate → Models does, into `<folder>`, and prints the installed model's folder (for the Mac
/// runner's check, docs/PLAN-offline-speech-model.md R11).
enum SpeechModelProbe {
    static func download(into path: String) -> Int32 {
        let installer = SpeechModelInstaller(base: URL(fileURLWithPath: path, isDirectory: true), fetch: SpeechModelStore.fetch)
        let done = DispatchSemaphore(value: 0)
        let result = Box()
        Task.detached {
            do {
                try await installer.download { received, total in
                    if received == total || received % 50_000_000 < 1_000_000 {
                        FileHandle.standardError.write(Data("\(received / 1_000_000) of \(total / 1_000_000) MB\n".utf8))
                    }
                }
                result.code = 0
            } catch {
                FileHandle.standardError.write(Data("failed: \(error)\n".utf8))
                result.code = 1
            }
            done.signal()
        }
        done.wait()
        if result.code == 0 { print(installer.folder.path) }
        return result.code
    }

    private final class Box: @unchecked Sendable { var code: Int32 = 1 }
}
