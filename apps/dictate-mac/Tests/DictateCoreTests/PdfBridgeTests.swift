import CoreGraphics
@testable import DictateCore
import Foundation
import Testing

@Suite struct PdfBridgeTests {
    private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3])

    @Test func takesOnlyAPngPicture() {
        #expect(TextReading.picture(from: ["png": png.base64EncodedString()]) == png)
        #expect(TextReading.picture(from: ["png": Data("%PDF-1.4".utf8).base64EncodedString()]) == nil)
        #expect(TextReading.picture(from: ["png": "not base64!"]) == nil)
        #expect(TextReading.picture(from: "png") == nil)
        #expect(TextReading.picture(from: nil) == nil)
    }

    @Test func turnsVisionBoxesToFractionsFromTheTopLeft() {
        let answer = TextReading.answer([
            .init(text: " Invoice 42 ", box: CGRect(x: 0.1, y: 0.7, width: 0.3, height: 0.05), confidence: 0.625),
            .init(text: "  ", box: CGRect(x: 0, y: 0, width: 0.1, height: 0.1)),
            .init(text: "Edge", box: CGRect(x: -0.1, y: 0.95, width: 0.2, height: 0.1)),
        ])
        #expect(answer["ok"] as? Bool == true)
        let lines = answer["lines"] as? [[String: Any]] ?? []
        #expect(lines.count == 2)
        #expect(lines[0]["text"] as? String == "Invoice 42")
        #expect(lines[0]["confidence"] as? Double == 0.625)
        #expect(lines[1]["confidence"] == nil)
        #expect(abs((lines[0]["x"] as? Double ?? -1) - 0.1) < 1e-9)
        #expect(abs((lines[0]["y"] as? Double ?? -1) - 0.25) < 1e-9)
        #expect(abs((lines[0]["height"] as? Double ?? -1) - 0.05) < 1e-9)
        // Off the picture: kept inside it.
        #expect(lines[1]["x"] as? Double == 0)
        #expect(lines[1]["y"] as? Double == 0)
    }

    @Test func droppedFilesKeepTheirOrderAndSkipFolders() {
        let a = URL(fileURLWithPath: "/tmp/a.pdf")
        let folder = URL(fileURLWithPath: "/tmp/folder/", isDirectory: true)
        let b = URL(fileURLWithPath: "/tmp/b.txt")
        let result = DroppedFiles.payload([a, folder, b], read: { Data($0.lastPathComponent.utf8) }, size: { _ in 10 })
        guard case let .success(files) = result else {
            Issue.record("\(result)")
            return
        }
        #expect(files.map { $0["name"] } == ["a.pdf", "b.txt"])
        #expect(files[0]["base64"] == Data("a.pdf".utf8).base64EncodedString())
    }

    @Test func refusesNothingTooManyAndTooLarge() {
        let a = URL(fileURLWithPath: "/tmp/a.pdf")
        #expect(DroppedFiles.payload([], read: { _ in Data() }) == .failure(.nothing))
        #expect(DroppedFiles.payload([URL(string: "https://example.com/a.pdf")!], read: { _ in Data([1]) }) == .failure(.nothing))
        #expect(
            DroppedFiles.payload(Array(repeating: a, count: 21), read: { _ in Data([1]) }, size: { _ in 1 })
                == .failure(.tooMany)
        )
        #expect(
            DroppedFiles.payload([a], read: { _ in Data([1]) }, size: { _ in DroppedFiles.maxBytes + 1 })
                == .failure(.tooLarge("a.pdf"))
        )
        #expect(DroppedFiles.message(.tooLarge("a.pdf")).contains("a.pdf"))
        // Each under the limit, together over it.
        #expect(
            DroppedFiles.payload(Array(repeating: a, count: 4), read: { _ in Data([1]) }, size: { _ in 90 * 1024 * 1024 })
                == .failure(.tooMuch)
        )
        #expect(!DroppedFiles.message(.tooMuch).isEmpty)
    }

    @Test func refusesHugePictures() {
        #expect(TextReading.fits(width: 2900, height: 2200))
        #expect(!TextReading.fits(width: 50000, height: 50000))
        #expect(!TextReading.fits(width: 0, height: 10))
    }

    @Test func readsThePagesAnswer() {
        #expect(DroppedFiles.parse(["ok": true, "opened": 2, "path": "/files/x"]) == .opened(2))
        #expect(DroppedFiles.parse(["missing": true]) == .notReady)
        #expect(DroppedFiles.parse(nil) == .notReady)
        #expect(
            DroppedFiles.parse(["ok": false, "error": "Sign in to Hotsauce to add files."])
                == .failed("Sign in to Hotsauce to add files.")
        )
        #expect(DroppedFiles.parse(["ok": 1]) == .failed("Couldn’t add those files."))
    }
}
