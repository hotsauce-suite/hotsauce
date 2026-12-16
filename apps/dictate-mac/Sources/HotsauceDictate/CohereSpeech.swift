import CoreML
import DictateCore
import FluidAudio
import Foundation

/// Writes a dictation up with the downloaded Cohere Transcribe 2 Nano model on the Neural Engine
/// (docs/PLAN-offline-speech-model.md R4, R5), through FluidAudio. The audio never leaves the Mac.
/// The models load once and stay loaded (about 80 MB).
actor CohereSpeech {
    enum LoadState: Equatable, Sendable {
        case idle
        case loading
        case ready
        case failed(String)
    }

    static let shared = CohereSpeech()

    private var loaded: (folder: URL, models: CoherePipeline.LoadedModels)?
    private var loading: Task<CoherePipeline.LoadedModels, Error>?
    private(set) var loadState: LoadState = .idle
    private let pipeline = CoherePipeline()

    /// Loads the model ahead of the first dictation, so that one isn't slow.
    func warm(_ folder: URL) async {
        do {
            _ = try await models(folder)
        } catch is CancellationError {
            // Unloaded mid-warm (e.g. Remove).
        } catch {
            NSLog("Hotsauce: failed to warm offline model (%@)", String(describing: error))
        }
    }

    /// Whether the model is loaded for `folder`: a dictation never waits for a cold load (which
    /// can take many seconds the first time the Neural Engine sees it).
    func isReady(_ folder: URL) -> Bool {
        loaded?.folder == folder
    }

    /// After Remove. A load still running is dropped when it ends.
    func unload() {
        generation += 1
        loaded = nil
        loading = nil
        loadState = .idle
    }

    private var generation = 0

    /// The Neural Engine by default (FluidAudio's choice). `HOTSAUCE_MODEL_COMPUTE=cpuAndGPU` or
    /// `cpuOnly` is for the CI runner's virtual Mac, which has no Neural Engine.
    private static var computeUnits: MLComputeUnits? {
        switch ProcessInfo.processInfo.environment["HOTSAUCE_MODEL_COMPUTE"] {
        case "cpuAndGPU": .cpuAndGPU
        case "cpuOnly": .cpuOnly
        default: nil
        }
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
        loadState = .loading
        let task = Task {
            try await CoherePipeline.loadModels(
                encoderDir: folder, decoderDir: folder, vocabDir: folder,
                model: .transcribe2Nano,
                computeUnits: Self.computeUnits,
                wordTimestamps: false
            )
        }
        loading = task
        let started = generation
        let models: CoherePipeline.LoadedModels
        do {
            models = try await task.value
        } catch {
            if generation == started {
                loading = nil
                loadState = .failed(error.localizedDescription)
            }
            throw error
        }
        guard generation == started else { throw CancellationError() }
        loading = nil
        loaded = (folder, models)
        loadState = .ready
        return models
    }
}
