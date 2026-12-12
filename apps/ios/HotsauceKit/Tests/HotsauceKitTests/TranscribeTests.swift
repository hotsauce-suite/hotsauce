import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I4.
@Suite struct TranscribeTests {
    let client = TranscribeClient(server: URL(string: "https://hotsauce.example.com")!, key: "hdt_" + String(repeating: "a", count: 40))

    @Test(arguments: CleanupChoice.allCases)
    func sendsTheWavWithTheKeyAndTheChoice(_ choice: CleanupChoice) {
        let wav = WAV.encode(samples: [0, 1, 2])
        let request = client.request(wav: wav, choice: choice)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://hotsauce.example.com/api/dictation/transcribe?mode=\(choice.rawValue)")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + client.key)
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "audio/wav")
        #expect(request.httpBody == wav)
    }

    @Test func readsTheText() throws {
        let body = Data(#"{"text":"Hello there.","raw":"hello there","cleaned":true,"durationMs":1200,"ms":{"asr":300,"llm":200}}"#.utf8)
        #expect(try TranscribeClient.decode(status: 200, body: body) == Transcript(text: "Hello there.", durationMs: 1200))
    }

    @Test func aRefusedKeyMeansConnectAgain() {
        #expect(throws: TranscribeError.notConnected) { try TranscribeClient.decode(status: 401, body: Data()) }
        #expect(!TranscribeError.notConnected.canRetry)
    }

    @Test func passesOnTheServersMessage() {
        let body = Data(#"{"error":{"code":"bad_request","message":"That recording was empty"}}"#.utf8)
        #expect(throws: TranscribeError.server(status: 400, message: "That recording was empty")) {
            try TranscribeClient.decode(status: 400, body: body)
        }
    }

    @Test func busyOrUnreachableCanBeTriedAgain() {
        #expect(TranscribeError.network.canRetry)
        #expect(TranscribeError.server(status: 503, message: "").canRetry)
        #expect(TranscribeError.server(status: 429, message: "").canRetry)
        #expect(!TranscribeError.server(status: 400, message: "").canRetry)
    }

    @Test func unexpectedAnswersAreErrors() {
        #expect(throws: TranscribeError.self) { try TranscribeClient.decode(status: 200, body: Data("<html>".utf8)) }
    }
}
