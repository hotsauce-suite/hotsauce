import Foundation

/// The downloadable offline speech model (docs/PLAN-offline-speech-model.md): Cohere Transcribe 2
/// Nano (Apache-2.0) as Core ML, run by FluidAudio. Pinned to one revision; every file's size and
/// SHA-256 are checked before the model is used (R1, R2).
public enum OfflineSpeechModel {
    public struct File: Equatable, Sendable {
        /// Relative to the model folder (and to the repo's `q8/` folder).
        public let path: String
        public let size: Int64
        public let sha256: String
    }

    public static let name = "Cohere Transcribe 2 Nano"
    public static let repo = "FluidInference/cohere-transcribe-2.0-nano-coreml"
    public static let revision = "98f452ae43451bd13c66d9a9ef697f439c5e8a61"
    /// The folder inside the repo the files come from (INT8 encoder, FP16 decoder).
    public static let remoteFolder = "q8"

    public static let files: [File] = [
        File(path: "cohere_encoder_v3.mlmodelc/analytics/coremldata.bin", size: 243, sha256: "c467108ec9242bedfdc18019cd433fd7af1aeaeee579b1ca7282f7cb78cc0287"),
        File(path: "cohere_encoder_v3.mlmodelc/coremldata.bin", size: 758, sha256: "a8a91233101c67e7cf5b20651960075b78cb84ddfefe5ddcbf2ff364c1505192"),
        File(path: "cohere_encoder_v3.mlmodelc/metadata.json", size: 3600, sha256: "35483b73da322692e7900ed793e8aa8430a89da6bc436f021fee4d32a2e4a5ab"),
        File(path: "cohere_encoder_v3.mlmodelc/model.mil", size: 1_276_775, sha256: "f3e39a468d1056b3aaab655dc1d4a56fc51052c50f5ca75c647e4e72e7b1461a"),
        File(path: "cohere_encoder_v3.mlmodelc/weights/weight.bin", size: 359_977_728, sha256: "6c7432dab450c7ada136c3b7efaceaac68cbddfba32c0cf664b07e79c8229475"),
        File(path: "cohere_decoder_cache_external_v4.mlmodelc/analytics/coremldata.bin", size: 243, sha256: "a41164899ccfa5303fe62d87796f4bf5df43bb415d72abc46f7b88c8b9d0cb08"),
        File(path: "cohere_decoder_cache_external_v4.mlmodelc/coremldata.bin", size: 1127, sha256: "00c43be36ed504cc3a3b32c1e7b16e8ed41c9d8e55fdcf4a16f7def5a191cbba"),
        File(path: "cohere_decoder_cache_external_v4.mlmodelc/metadata.json", size: 8703, sha256: "75d4b5b4eaa8b5f590ec34092cb14fbf9b48de09f726930c09ddceb14c357008"),
        File(path: "cohere_decoder_cache_external_v4.mlmodelc/model.mil", size: 193_766, sha256: "e01bc229146924fb5a8f5aa72f104dfd263ebe360189cc4a99815296ce29d386"),
        File(path: "cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin", size: 167_981_120, sha256: "466109cd7329c4c821a9dcd6fe100280aa07a64c7f2882a40788243d6403417f"),
        File(path: "vocab.json", size: 322_131, sha256: "43439bf10b6818ed8df748a119abd0c8bd8d4d783baf5fa470d3a16903311076"),
    ]

    public static var totalBytes: Int64 { files.reduce(0) { $0 + $1.size } }

    /// Where a file is downloaded from: the pinned revision, never `main`.
    public static func url(for file: File) -> URL {
        URL(string: "https://huggingface.co/\(repo)/resolve/\(revision)/\(remoteFolder)/\(file.path)")!
    }

    /// The installed model's folder under `base` (Application Support/Hotsauce/SpeechModels); a
    /// new revision gets a new folder, so an old download is never mistaken for it.
    public static func folder(in base: URL) -> URL {
        base.appendingPathComponent("cohere-transcribe-2.0-nano-\(revision.prefix(12))", isDirectory: true)
    }

    /// Whether a folder holds the whole model (R3): every file, at its size. `sizeOf` answers nil
    /// for a missing file.
    public static func isComplete(sizeOf: (String) -> Int64?) -> Bool {
        files.allSatisfy { sizeOf($0.path) == $0.size }
    }

    /// The language to give the model (R5): the Mac's first language when it's one of the
    /// model's 14, else nil (the model detects it). Short dictations detect poorly, so the Mac's
    /// language is the better guess.
    public static let languages: Set<String> = ["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"]

    public static func language(preferred: [String]) -> String? {
        guard let first = preferred.first else { return nil }
        let code = String(first.split(whereSeparator: { $0 == "-" || $0 == "_" }).first ?? "").lowercased()
        return languages.contains(code) ? code : nil
    }

    /// How `--on-device-file` chooses and warms its engine (R9). Default `auto` warms an
    /// installed model before calling `OnDeviceSpeech.transcribe`, matching the running app
    /// instead of always falling back to Apple's speech with `model_not_warm` in a cold CLI process.
    public enum ProbePlan: Equatable, Sendable {
        case apple
        case model(URL)
        case missingModelDir
        case auto(warmFolder: URL?)
    }

    public static func probePlan(engine: String?, modelDir: URL?, installedFolder: URL?) -> ProbePlan {
        switch engine {
        case "apple": .apple
        case "model":
            if let folder = modelDir ?? installedFolder { .model(folder) } else { .missingModelDir }
        default:
            .auto(warmFolder: installedFolder)
        }
    }
}

/// Which engine writes an on-device dictation up (R4).
public enum OfflineEngine: String, Equatable, Sendable {
    case model
    case apple

    public static func choose(modelInstalled: Bool, appleSilicon: Bool) -> OfflineEngine {
        modelInstalled && appleSilicon ? .model : .apple
    }
}

/// Where the model's download stands on this Mac (R6).
public enum SpeechModelState: Equatable, Sendable {
    case absent
    case downloading(received: Int64, total: Int64)
    case installed
    case failed(String)
    /// An Intel Mac: Apple's speech only.
    case unsupported

    /// Whether first-run setup offers the download (R13): not on an Intel Mac, and not once the
    /// model is on the Mac, unless the download was started from that offer (it then says Ready).
    public func offered(startedHere: Bool) -> Bool {
        switch self {
        case .unsupported: return false
        case .installed: return startedHere
        case .absent, .downloading, .failed: return true
        }
    }

    /// As the page reads it (apps/web/src/lib/macSpeechModel.ts).
    public var reply: [String: Any] {
        var reply: [String: Any] = [
            "name": OfflineSpeechModel.name,
            "total": OfflineSpeechModel.totalBytes,
            "received": 0,
        ]
        switch self {
        case .absent: reply["state"] = "absent"
        case let .downloading(received, total):
            reply["state"] = "downloading"
            reply["received"] = received
            reply["total"] = total
        case .installed: reply["state"] = "installed"
        case let .failed(error):
            reply["state"] = "failed"
            reply["error"] = error
        case .unsupported: reply["state"] = "unsupported"
        }
        return reply
    }
}

/// Dictate → Models asks the Mac about the model with
/// `webkit.messageHandlers.hotsauceSpeechModel.postMessage({type})` (R6).
public enum SpeechModelBridge {
    public static let handlerName = "hotsauceSpeechModel"

    public enum Request: String, CaseIterable, Sendable {
        case get, download, cancel, remove
    }

    /// Strict: exactly `{type: <one of the requests>}`, anything else is no request.
    public static func parse(_ body: Any) -> Request? {
        guard let message = body as? [String: Any], message.count == 1, let type = message["type"] as? String else { return nil }
        return Request(rawValue: type)
    }
}
