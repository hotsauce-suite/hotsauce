import Accelerate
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

    /// Loads the model ahead of the first dictation (including a tiny dummy inference inside
    /// `models(_:)` so Core ML compiles the Neural Engine graph before `isReady` becomes true).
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
        guard !samples.isEmpty else { return "" }
        let models = try await models(folder)
        var audio = vDSP.integerToFloatingPoint(samples, floatingPointType: Float.self)
        var scale: Float = 1.0 / 32_768.0
        audio.withUnsafeMutableBufferPointer { buf in
            guard let base = buf.baseAddress else { return }
            vDSP_vsmul(base, 1, &scale, base, 1, vDSP_Length(buf.count))
        }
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
        let pipeline = self.pipeline
        let task = Task {
            let loaded = try await CoherePipeline.loadModels(
                encoderDir: folder, decoderDir: folder, vocabDir: folder,
                model: .transcribe2Nano,
                computeUnits: Self.computeUnits,
                wordTimestamps: false
            )
            // Materialize the Neural Engine plan now, before `isReady` becomes true, so the first
            // dictation doesn't pay ~500 ms+ of cold Core ML compilation or queue behind warmup.
            let silence = [Float](repeating: 0, count: 1_600)
            _ = try? await pipeline.transcribeLong(
                audio: silence,
                models: loaded,
                language: .english,
                transcriptMode: .clean
            )
            return loaded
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
