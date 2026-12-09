// swift-tools-version:6.2
import PackageDescription

// Hotsauce Dictate for Mac. `swift build` and `swift test` need only the Command Line Tools (Swift
// 6.2 or newer); scripts/build-app.sh assembles, signs and zips Hotsauce.app.
//
// FluidAudio (Apache-2.0) runs the downloadable offline speech model
// (docs/PLAN-offline-speech-model.md). Its traits are all off: no text-to-speech (whose word lists
// come from GPL eSpeak NG), no diarization and no prebuilt NeMo text-processing binary. Traits need
// tools 6.2, which is why this manifest asks for it. Pinned to a commit: the Neural Engine-safe
// Cohere exports (FluidAudio #1242) aren't in a tagged release yet.
let package = Package(
    name: "HotsauceDictate",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(
            url: "https://github.com/FluidInference/FluidAudio.git",
            revision: "4f2da071b5c4d2fd948676163fb55a4a78e5de3c",
            traits: []
        ),
    ],
    targets: [
        // Everything that can be tested without a microphone, a keyboard or a server.
        .target(name: "DictateCore", swiftSettings: [.swiftLanguageMode(.v5)]),
        .executableTarget(
            name: "HotsauceDictate",
            dependencies: ["DictateCore", .product(name: "FluidAudio", package: "FluidAudio")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(name: "DictateCoreTests", dependencies: ["DictateCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
