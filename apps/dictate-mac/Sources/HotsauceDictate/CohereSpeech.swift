import CoreML
import DictateCore
import FluidAudio
import Foundation

/// Writes a dictation up with the downloaded Cohere Transcribe 2 Nano model on the Neural Engine
/// (docs/PLAN-offline-speech-model.md R4, R5), through FluidAudio. The audio never leaves the Mac.
/// The models load once and stay loaded (about 80 MB).
actor CohereSpeech {
    static let shared = CohereSpeech()

    private var loaded: (folder: URL, models: CoherePipeline.LoadedModels)?
    private var loading: Task<CoherePipeline.LoadedModels, Error>?
    private let pipeline = CoherePipeline()

    /// Loads the model ahead of the first dictation, so that one isn't slow.
    func warm(_ folder: URL) async {
        _ = try? await models(folder)
    }

    func unload() {
        loaded = nil
        loading?.cancel()
        loading = nil
    }

    /// The text of 16 kHz mono 16-bit samples, clean (no "uh", no repeats). `language` is a code
    /// from `OfflineSpeechModel.language(preferred:)`, or nil to let the model detect it.
    func transcribe(_ samples: [Int16], folder: URL, language: String?) async throws -> String {
        let models = try await models(folder)
        let audio = samples.map { Float($0) / 32_768 }
        let result = try await pipeline.transcribeLong(
            audio: audio,
            models: models,
            language: language.flatMap(CohereAsrConfig.Language.init(rawValue:)),
            transcriptMode: .clean
        )
        return result.text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func models(_ folder: URL) async throws -> CoherePipeline.LoadedModels {
        if let loaded, loaded.folder == folder { return loaded.models }
        if let loading { return try await loading.value }
        let task = Task {
            try await CoherePipeline.loadModels(
                encoderDir: folder, decoderDir: folder, vocabDir: folder,
                model: .transcribe2Nano,
                wordTimestamps: false
            )
        }
        loading = task
        defer { loading = nil }
        let models = try await task.value
        loaded = (folder, models)
        return models
    }
}
