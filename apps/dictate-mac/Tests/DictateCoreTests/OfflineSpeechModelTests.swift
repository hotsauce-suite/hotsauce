import CryptoKit
import Foundation
import Testing
@testable import DictateCore

// docs/PLAN-offline-speech-model.md: the downloadable offline model.
@Suite struct OfflineSpeechModelTests {
    // R1
    @Test func pinsEveryFileToOneRevision() {
        #expect(OfflineSpeechModel.files.count == 11)
        #expect(OfflineSpeechModel.totalBytes == 529_766_194)
        for file in OfflineSpeechModel.files {
            let url = OfflineSpeechModel.url(for: file).absoluteString
            #expect(url.hasPrefix("https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml/resolve/\(OfflineSpeechModel.revision)/q8/"))
            #expect(file.sha256.count == 64)
        }
        #expect(!OfflineSpeechModel.revision.contains("main"))
        // The Neural Engine-safe exports (FluidAudio #1242), never the older ones.
        #expect(OfflineSpeechModel.files.contains { $0.path.hasPrefix("cohere_encoder_v3.mlmodelc/") })
        #expect(OfflineSpeechModel.files.contains { $0.path.hasPrefix("cohere_decoder_cache_external_v4.mlmodelc/") })
    }

    // R3
    @Test func countsAsInstalledOnlyWithEveryFileAtItsSize() {
        let sizes = Dictionary(uniqueKeysWithValues: OfflineSpeechModel.files.map { ($0.path, $0.size) })
        #expect(OfflineSpeechModel.isComplete { sizes[$0] })
        var short = sizes
        short["vocab.json"] = 10
        #expect(!OfflineSpeechModel.isComplete { short[$0] })
        var missing = sizes
        missing["vocab.json"] = nil
        #expect(!OfflineSpeechModel.isComplete { missing[$0] })
    }

    // R4
    @Test func usesTheModelOnlyWhenInstalledOnAppleSilicon() {
        #expect(OfflineEngine.choose(modelInstalled: true, appleSilicon: true) == .model)
        #expect(OfflineEngine.choose(modelInstalled: false, appleSilicon: true) == .apple)
        #expect(OfflineEngine.choose(modelInstalled: true, appleSilicon: false) == .apple)
    }

    // R5
    @Test func givesTheModelTheMacsLanguageWhenItKnowsIt() {
        #expect(OfflineSpeechModel.language(preferred: ["en-US", "fr-FR"]) == "en")
        #expect(OfflineSpeechModel.language(preferred: ["pt_BR"]) == "pt")
        #expect(OfflineSpeechModel.language(preferred: ["zh-Hans-CN"]) == "zh")
        #expect(OfflineSpeechModel.language(preferred: ["sv-SE", "en-US"]) == nil)
        #expect(OfflineSpeechModel.language(preferred: []) == nil)
    }

    // R6
    @Test func readsOnlyTheFourRequests() {
        #expect(SpeechModelBridge.parse(["type": "get"]) == .get)
        #expect(SpeechModelBridge.parse(["type": "download"]) == .download)
        #expect(SpeechModelBridge.parse(["type": "cancel"]) == .cancel)
        #expect(SpeechModelBridge.parse(["type": "remove"]) == .remove)
        #expect(SpeechModelBridge.parse(["type": "install"]) == nil)
        #expect(SpeechModelBridge.parse(["type": "get", "extra": 1]) == nil)
        #expect(SpeechModelBridge.parse("get") == nil)
        #expect(SpeechModelBridge.parse(["type": 1]) == nil)
    }

    @Test func answersWithTheState() {
        let downloading = SpeechModelState.downloading(received: 10, total: 20).reply
        #expect(downloading["state"] as? String == "downloading")
        #expect(downloading["received"] as? Int64 == 10)
        #expect(downloading["total"] as? Int64 == 20)
        #expect(downloading["name"] as? String == "Cohere Transcribe 2 Nano")
        let failed = SpeechModelState.failed("No space").reply
        #expect(failed["state"] as? String == "failed")
        #expect(failed["error"] as? String == "No space")
        #expect(SpeechModelState.installed.reply["state"] as? String == "installed")
        #expect(SpeechModelState.absent.reply["state"] as? String == "absent")
        #expect(SpeechModelState.unsupported.reply["state"] as? String == "unsupported")
        #expect(SpeechModelState.installed.reply["error"] == nil)
    }

    @Test func setupOffersTheDownloadUntilTheModelIsOnTheMac() {
        #expect(SpeechModelState.absent.offered(startedHere: false))
        #expect(SpeechModelState.downloading(received: 1, total: 2).offered(startedHere: false))
        #expect(SpeechModelState.failed("No space").offered(startedHere: false))
        #expect(!SpeechModelState.installed.offered(startedHere: false))
        #expect(SpeechModelState.installed.offered(startedHere: true))
        #expect(!SpeechModelState.unsupported.offered(startedHere: true))
    }

    // R9: default auto probe warms the installed model so a cold CLI launch doesn't always fall back.
    @Test func onDeviceProbeWarmsInstalledModelByDefault() {
        let installed = URL(fileURLWithPath: "/models/installed", isDirectory: true)
        let explicit = URL(fileURLWithPath: "/models/explicit", isDirectory: true)
        #expect(OfflineSpeechModel.probePlan(engine: nil, modelDir: nil, installedFolder: installed) == .auto(warmFolder: installed))
        #expect(OfflineSpeechModel.probePlan(engine: "auto", modelDir: nil, installedFolder: installed) == .auto(warmFolder: installed))
        #expect(OfflineSpeechModel.probePlan(engine: nil, modelDir: nil, installedFolder: nil) == .auto(warmFolder: nil))
        #expect(OfflineSpeechModel.probePlan(engine: "apple", modelDir: explicit, installedFolder: installed) == .apple)
        #expect(OfflineSpeechModel.probePlan(engine: "model", modelDir: explicit, installedFolder: installed) == .model(explicit))
        #expect(OfflineSpeechModel.probePlan(engine: "model", modelDir: nil, installedFolder: installed) == .model(installed))
        #expect(OfflineSpeechModel.probePlan(engine: "model", modelDir: nil, installedFolder: nil) == .missingModelDir)
    }
}

// R2, R3: the installer, with a fake network.
@Suite struct SpeechModelInstallerTests {
    private static func file(_ path: String, _ body: String) -> OfflineSpeechModel.File {
        let data = Data(body.utf8)
        let hex = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return OfflineSpeechModel.File(path: path, size: Int64(data.count), sha256: hex)
    }

    private let files = [file("a.mlmodelc/weights/weight.bin", "weights"), file("vocab.json", "{\"0\":\"a\"}")]
    private let bodies = ["a.mlmodelc/weights/weight.bin": "weights", "vocab.json": "{\"0\":\"a\"}"]

    private func base() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("speech-model-\(UUID().uuidString)", isDirectory: true)
    }

    // The disk is faked too: a CI Mac with little room left must not fail these (R2).
    private func installer(_ base: URL, serve: [String: String], free: Int64? = 1_000_000_000_000) -> SpeechModelInstaller {
        SpeechModelInstaller(base: base, files: files, url: { URL(string: "https://example.test/\($0.path)")! }, freeSpace: { _ in free }) { from, to, progress in
            let path = String(from.path.dropFirst())
            guard let body = serve[path] else { throw URLError(.fileDoesNotExist) }
            try Data(body.utf8).write(to: to)
            progress(Int64(body.utf8.count))
        }
    }

    @Test func installsOnlyAfterEveryFileChecksOut() async throws {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        let installer = installer(base, serve: bodies)
        #expect(!installer.isInstalled)
        let seen = Seen()
        try await installer.download { received, total in seen.add(received, total) }
        #expect(installer.isInstalled)
        #expect(seen.last?.0 == 16)
        #expect(seen.last?.1 == 16)
        #expect(!FileManager.default.fileExists(atPath: installer.folder.appendingPathExtension("partial").path))
        #expect(try String(contentsOf: installer.folder.appendingPathComponent("vocab.json"), encoding: .utf8) == "{\"0\":\"a\"}")
    }

    @Test func installsNothingWhenAFileIsDamaged() async {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        var damaged = bodies
        damaged["vocab.json"] = "{\"0\":\"b\"}" // same size, other bytes
        let installer = installer(base, serve: damaged)
        await #expect(throws: SpeechModelInstaller.Failure.damaged("vocab.json")) {
            try await installer.download { _, _ in }
        }
        #expect(!installer.isInstalled)
        #expect(!FileManager.default.fileExists(atPath: installer.folder.path))
        #expect(!FileManager.default.fileExists(atPath: installer.folder.appendingPathExtension("partial").path))
    }

    @Test func installsNothingWhenTheDiskIsNearlyFull() async {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        let installer = installer(base, serve: bodies, free: 100_000_000)
        await #expect(throws: SpeechModelInstaller.Failure.noSpace) { try await installer.download { _, _ in } }
        #expect(!installer.isInstalled)
        #expect(!FileManager.default.fileExists(atPath: installer.folder.appendingPathExtension("partial").path))
    }

    @Test func installsWhenTheMacWontSayHowMuchIsFree() async throws {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        let installer = installer(base, serve: bodies, free: nil)
        try await installer.download { _, _ in }
        #expect(installer.isInstalled)
    }

    @Test func installsNothingWhenTheNetworkFails() async {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        let installer = installer(base, serve: ["a.mlmodelc/weights/weight.bin": "weights"])
        await #expect(throws: URLError.self) { try await installer.download { _, _ in } }
        #expect(!installer.isInstalled)
        #expect(!FileManager.default.fileExists(atPath: installer.folder.appendingPathExtension("partial").path))
    }

    @Test func removeDeletesTheModel() async throws {
        let base = base()
        defer { try? FileManager.default.removeItem(at: base) }
        let installer = installer(base, serve: bodies)
        try await installer.download { _, _ in }
        #expect(installer.isInstalled)
        await installer.remove()
        #expect(!installer.isInstalled)
        #expect(!FileManager.default.fileExists(atPath: installer.folder.path))
    }
}

private final class Seen: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [(Int64, Int64)] = []
    func add(_ received: Int64, _ total: Int64) {
        lock.lock()
        values.append((received, total))
        lock.unlock()
    }
    var last: (Int64, Int64)? {
        lock.lock()
        defer { lock.unlock() }
        return values.last
    }
}
