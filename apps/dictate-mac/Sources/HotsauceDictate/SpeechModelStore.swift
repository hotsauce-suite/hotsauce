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

    func handle(_ request: SpeechModelBridge.Request) {
        guard state != .unsupported else { return }
        switch request {
        case .get: break
        case .download: download()
        case .cancel: Task { await installer.cancel() }
        case .remove:
            Task {
                await installer.remove()
                await CohereSpeech.shared.unload()
                self.set(.absent)
            }
        }
    }

    private func download() {
        if case .downloading = state { return }
        if state == .installed { return }
        set(.downloading(received: 0, total: OfflineSpeechModel.totalBytes))
        let installer = installer
        Task {
            do {
                try await installer.download { received, total in
                    Task { @MainActor in
                        // A late progress report never undoes the end state.
                        if case .downloading = SpeechModelStore.shared.state {
                            SpeechModelStore.shared.set(.downloading(received: received, total: total))
                        }
                    }
                }
                self.set(.installed)
            } catch is CancellationError {
                self.set(.absent)
            } catch let error as URLError where error.code == .cancelled {
                self.set(.absent)
            } catch {
                self.set(.failed((error as? LocalizedError)?.errorDescription ?? error.localizedDescription))
            }
        }
    }

    private func set(_ next: SpeechModelState) {
        guard next != state else { return }
        state = next
        onChange?(next)
    }

    /// One file over URLSession, with progress, to `to`. Anything but a 200 is an error.
    nonisolated static func fetch(_ from: URL, _ to: URL, _ progress: @escaping @Sendable (Int64) -> Void) async throws {
        let delegate = ProgressDelegate(progress)
        var request = URLRequest(url: from)
        request.timeoutInterval = 60
        let (temp, response) = try await URLSession.shared.download(for: request, delegate: delegate)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            try? FileManager.default.removeItem(at: temp)
            throw URLError(.badServerResponse)
        }
        try? FileManager.default.removeItem(at: to)
        try FileManager.default.moveItem(at: temp, to: to)
    }
}

private final class ProgressDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let progress: @Sendable (Int64) -> Void
    init(_ progress: @escaping @Sendable (Int64) -> Void) { self.progress = progress }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        progress(totalBytesWritten)
    }

    // The async download(for:delegate:) hands the file back itself.
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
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
