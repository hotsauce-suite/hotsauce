import Foundation
import Testing
@testable import DictateCore

@Suite struct DirectDeepgramTests {
    private let grant = DirectSpeechGrant(
        provider: "deepgram",
        token: "dg-jwt-token",
        expiresAt: Date(timeIntervalSince1970: 1_800_000_600),
        url: URL(string: "wss://api.deepgram.com/v1/listen")!,
        model: "nova-3",
        keyterms: ["Hotsauce", "Haven"]
    )

    @Test func grantUsabilityHonorsExpiryLeeway() {
        #expect(grant.isUsable(now: Date(timeIntervalSince1970: 1_800_000_000)))
        #expect(!grant.isUsable(now: Date(timeIntervalSince1970: 1_800_000_550), leeway: 60))
        #expect(!grant.isUsable(now: Date(timeIntervalSince1970: 1_800_000_601)))
    }

    @Test func buildsStreamingListenURLWithKeytermsAndFormat() throws {
        let url = try #require(DirectDeepgram.listenURL(grant: grant, language: "en"))
        let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
        let items = components.queryItems ?? []
        #expect(url.scheme == "wss")
        #expect(url.host == "api.deepgram.com")
        #expect(url.path == "/v1/listen")
        #expect(items.first { $0.name == "encoding" }?.value == "linear16")
        #expect(items.first { $0.name == "sample_rate" }?.value == "16000")
        #expect(items.first { $0.name == "channels" }?.value == "1")
        #expect(items.first { $0.name == "interim_results" }?.value == "true")
        #expect(items.first { $0.name == "smart_format" }?.value == "true")
        #expect(items.first { $0.name == "endpointing" }?.value == "300")
        #expect(items.first { $0.name == "model" }?.value == "nova-3")
        #expect(items.first { $0.name == "language" }?.value == "en")
        #expect(items.filter { $0.name == "keyterm" }.map(\.value) == ["Hotsauce", "Haven"])
    }

    @Test func parsesDeepgramResultsAndAssemblesFinalsInOrder() {
        let finalJSON = #"{"type":"Results","start":1.2,"duration":0.8,"is_final":true,"channel":{"alternatives":[{"transcript":"world."}]}}"#
        let finalizedJSON = #"{"type":"Results","start":2.0,"duration":0.4,"is_final":true,"from_finalize":true,"channel":{"alternatives":[{"transcript":"Done."}]}}"#
        let finalizeEmptyJSON = #"{"type":"Results","start":2.4,"duration":0.0,"is_final":true,"from_finalize":true,"channel":{"alternatives":[{"transcript":""}]}}"#
        let interimJSON = #"{"type":"Results","start":0.0,"duration":0.5,"is_final":false,"channel":{"alternatives":[{"transcript":"Hello"}]}}"#
        let emptyJSON = #"{"type":"Results","start":2.0,"duration":0.1,"is_final":true,"channel":{"alternatives":[{"transcript":"   "}]}}"#
        let metaJSON = #"{"type":"Metadata","request_id":"abc"}"#

        #expect(DirectDeepgram.parseMessage(finalJSON) == .segment(text: "world.", start: 1.2, isFinal: true, fromFinalize: false))
        #expect(DirectDeepgram.parseMessage(finalizedJSON) == .segment(text: "Done.", start: 2.0, isFinal: true, fromFinalize: true))
        #expect(DirectDeepgram.parseMessage(finalizeEmptyJSON) == .finalizeEmpty)
        #expect(DirectDeepgram.parseMessage(interimJSON) == .segment(text: "Hello", start: 0.0, isFinal: false, fromFinalize: false))
        #expect(DirectDeepgram.parseMessage(emptyJSON) == .other)
        #expect(DirectDeepgram.parseMessage(metaJSON) == .metadata)

        let assembled = DirectDeepgram.assembleTranscript([
            (start: 1.2, text: "world."),
            (start: 0.0, text: "Hello"),
        ])
        #expect(assembled == "Hello world.")
    }

    @Test func clientRequestsAndDecodesDirectToken() throws {
        let client = DictationClient(server: URL(string: "https://office.example.com")!, token: "hdt_token")
        let req = client.urlRequestForDirectToken()
        #expect(req.url?.path == "/api/dictation/direct-token")
        #expect(req.httpMethod == "POST")
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer hdt_token")

        let body = #"{"provider":"deepgram","token":"dg-jwt","expiresAt":"2026-12-17T03:00:00.000Z","url":"wss://api.deepgram.com/v1/listen","model":"nova-3","keyterms":["Hotsauce"]}"#
        let decoded = try DictationClient.decodeDirectToken(status: 200, body: Data(body.utf8))
        #expect(decoded?.provider == "deepgram")
        #expect(decoded?.token == "dg-jwt")
        #expect(decoded?.model == "nova-3")
        #expect(decoded?.keyterms == ["Hotsauce"])

        #expect(try DictationClient.decodeDirectToken(status: 404, body: Data()) == nil)
        #expect(try DictationClient.decodeDirectToken(status: 503, body: Data()) == nil)
        #expect(throws: DictationError.notConnected) {
            _ = try DictationClient.decodeDirectToken(status: 401, body: Data())
        }
    }

    @Test func timingsIncludeDirectFlagWhenDirectStreamingIsUsed() {
        let timings = DictationTimings.server(
            audioMs: 3_000,
            keyUpToSendMs: 25,
            roundTripMs: 120,
            serverAsrMs: 110,
            serverLlmMs: 0,
            keyUpToTextMs: 145,
            streamed: true,
            direct: true
        )
        #expect(timings["direct"] == 1)
        #expect(timings["streamed"] == 1)
        #expect(timings["networkMs"] == 10)
    }
}
