// swift-tools-version:5.9
import PackageDescription

// Everything in the Hotsauce iPhone app that can be tested without a phone
// (docs/PLAN-iphone-dictation.md, slice 2). `swift test` runs on a Mac or Linux; the app and the
// keyboard (apps/ios/project.yml) link it.
let package = Package(
    name: "HotsauceKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "HotsauceKit", targets: ["HotsauceKit"])],
    targets: [
        .target(name: "HotsauceKit"),
        .testTarget(name: "HotsauceKitTests", dependencies: ["HotsauceKit"]),
    ]
)
