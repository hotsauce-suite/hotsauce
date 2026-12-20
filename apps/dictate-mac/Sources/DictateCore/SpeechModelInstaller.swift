import CryptoKit
import Foundation

/// Downloads, checks, installs and removes the offline speech model (docs/PLAN-offline-speech-model.md
/// R2, R3). The network is a `fetch` the app passes in (URLSession there, a fake in tests): it
/// saves one URL to a file and reports bytes as they arrive.
public actor SpeechModelInstaller {
    public typealias Fetch = @Sendable (_ from: URL, _ to: URL, _ progress: @escaping @Sendable (Int64) -> Void) async throws -> Void

    public enum Failure: LocalizedError, Equatable {
        case damaged(String)
        case noSpace

        public var errorDescription: String? {
            switch self {
            case let .damaged(path): "A downloaded file didn’t check out (\(path)); try again"
            case .noSpace: "Not enough free space on this Mac"
            }
        }
    }

    private let base: URL
    private let files: [OfflineSpeechModel.File]
    private let url: @Sendable (OfflineSpeechModel.File) -> URL
    private let fetch: Fetch
    private let freeSpace: @Sendable (URL) -> Int64?
    private var running: Task<Void, Error>?

    /// `base`: Application Support/Hotsauce/SpeechModels. `files`, `url` and `freeSpace` are the
    /// model's own and the Mac's real disk unless a test passes others.
    public init(
        base: URL,
        files: [OfflineSpeechModel.File] = OfflineSpeechModel.files,
        url: @escaping @Sendable (OfflineSpeechModel.File) -> URL = { OfflineSpeechModel.url(for: $0) },
        freeSpace: @escaping @Sendable (URL) -> Int64? = SpeechModelInstaller.volumeFreeSpace,
        fetch: @escaping Fetch
    ) {
        self.base = base
        self.files = files
        self.url = url
        self.freeSpace = freeSpace
        self.fetch = fetch
    }

    /// Bytes free for important use on the volume holding `base`, or nil when the Mac won't say.
    public static let volumeFreeSpace: @Sendable (URL) -> Int64? = { base in
        try? base.ensuringDirectory()
            .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            .volumeAvailableCapacityForImportantUsage
    }

    public nonisolated var folder: URL { OfflineSpeechModel.folder(in: base) }
    private nonisolated var partial: URL { folder.appendingPathExtension("partial") }

    /// Every file there at its size (R3). Cheap: no hashing.
    public nonisolated var isInstalled: Bool {
        let folder = folder
        return files.allSatisfy { file in
            let path = folder.appendingPathComponent(file.path).path
            let size = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? NSNumber)?.int64Value
            return size == file.size
        }
    }

    public var isDownloading: Bool { running != nil }

    /// Fetches every file into a partial folder, checks each one's size and SHA-256, then moves
    /// the folder into place (R2). `progress` gets the bytes so far of `total`.
    public func download(progress: @escaping @Sendable (_ received: Int64, _ total: Int64) -> Void) async throws {
        if isInstalled { return }
        if let running { return try await running.value }
        let total = files.reduce(0) { $0 + $1.size }
        let task = Task { [files, url, fetch, folder, partial, base, freeSpace] in
            let fm = FileManager.default
            if let free = freeSpace(base), free < total + 200_000_000 {
                throw Failure.noSpace
            }
            try? fm.removeItem(at: partial)
            try fm.createDirectory(at: partial, withIntermediateDirectories: true)
            var done: Int64 = 0
            for file in files {
                try Task.checkCancellation()
                let target = partial.appendingPathComponent(file.path)
                try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                let before = done
                try await fetch(url(file), target) { bytes in progress(before + min(bytes, file.size), total) }
                try Task.checkCancellation()
                guard Self.check(target, file) else {
                    throw Failure.damaged(file.path)
                }
                done += file.size
                progress(done, total)
            }
            try? fm.removeItem(at: folder)
            try fm.moveItem(at: partial, to: folder)
        }
        running = task
        defer { running = nil }
        do {
            // Cancelling the caller's task cancels the download too.
            try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        } catch {
            try? FileManager.default.removeItem(at: partial)
            throw error
        }
    }

    /// Stops a download and deletes what it fetched (R2).
    public func cancel() {
        running?.cancel()
    }

    /// Deletes the installed model, and any partial download (R2).
    public func remove() {
        running?.cancel()
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.removeItem(at: partial)
    }

    /// The file's size and SHA-256, read in chunks so a 360 MB file never sits in memory.
    static func check(_ url: URL, _ file: OfflineSpeechModel.File) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        var hasher = SHA256()
        var size: Int64 = 0
        while true {
            guard let chunk = try? handle.read(upToCount: 4 << 20), !chunk.isEmpty else { break }
            size += Int64(chunk.count)
            hasher.update(data: chunk)
        }
        let hex = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return size == file.size && hex == file.sha256
    }
}

private extension URL {
    func ensuringDirectory() throws -> URL {
        try FileManager.default.createDirectory(at: self, withIntermediateDirectories: true)
        return self
    }
}
