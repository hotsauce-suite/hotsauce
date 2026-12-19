import DictateCore
import Foundation
import Testing

@Suite struct VoiceEditionTests {
    @Test func plistDetectsEdition() {
        #expect(Brand.edition(from: nil) == .full)
        #expect(Brand.edition(from: [:]) == .full)
        #expect(Brand.edition(from: ["HotsauceEdition": "full"]) == .full)
        #expect(Brand.edition(from: ["HotsauceEdition": "voice"]) == .voice)
        #expect(Brand.edition(from: ["HotsauceEdition": "VOICE"]) == .voice)
    }

    @Test func voiceEditionIdentityAndIsolation() {
        let voice = Brand.Edition.voice
        let full = Brand.Edition.full

        #expect(voice.name == "Hotsauce Voice")
        #expect(voice.bundleId == "dev.hotsauce.voice")
        #expect(voice.bundleId != full.bundleId)
        #expect(voice.urlScheme == "hearth-voice")
        #expect(voice.altUrlScheme == "hotsauce-voice")
        #expect(voice.dictateScheme == "hearth-voice-dictate")
        #expect(voice.downloadAssetBase == "HotsauceVoice")
        #expect(voice.supportFolderName == "HotsauceVoice")
        #expect(voice.supportFolderName != full.supportFolderName)
        #expect(voice.homePath == "/meetings")

        #expect(Brand.activeRailShortcuts(for: .voice).map(\.path) == ["/meetings", "/dictate", "/settings"])
        #expect(QuickActions.active(for: .voice).map(\.path) == ["/meetings/start", "/dictate"])
        #expect(HistoryStore.url(for: .voice).path.contains("/HotsauceVoice/history.json"))
        #expect(HistoryStore.url(for: .full).path.contains("/HearthDictate/history.json"))

        let server = URL(string: "https://voice.example.com")!
        #expect(AppVersion.downloadURL(server: server, edition: .voice).absoluteString == "https://voice.example.com/downloads/HotsauceVoice.dmg")
        #expect(AppVersion.downloadURL(server: server, edition: .full).absoluteString == "https://voice.example.com/downloads/Hotsauce.dmg")
    }

    @Test func voiceLinksAndRouterUseIsolatedSchemes() {
        let voice = Brand.Edition.voice
        let server = URL(string: "https://voice.example.com")!
        let router = SuiteRouter(server: server, edition: voice)

        let connect = "hearth-voice-dictate://connect?token=hdt_1234567890abcdefghij&server=https://voice.example.com"
        let parsed = ConnectLink.parse(connect, scheme: voice.dictateScheme)
        #expect(parsed?.token == "hdt_1234567890abcdefghij")
        #expect(parsed?.server == server)
        // Full Hotsauce connect link must not match Voice scheme.
        #expect(ConnectLink.parse("hearth-dictate://connect?token=hdt_1234567890abcdefghij&server=https://voice.example.com", scheme: voice.dictateScheme) == nil)

        #expect(DictateLink.parse(URL(string: "hotsauce-voice://dictate/start")!, edition: voice) == .start)
        #expect(DictateLink.parse(URL(string: "hearth-voice://dictate/toggle")!, edition: voice) == .toggle)
        #expect(DictateLink.parse(URL(string: "hotsauce://dictate/start")!, edition: voice) == nil)
        #expect(DictateLink.normalized(URL(string: "hotsauce-voice://meetings/123")!, edition: voice).absoluteString == "hearth-voice://meetings/123")

        #expect(router.decide(URL(string: connect)!, isMainFrame: true, userClicked: true, newWindow: false) == .handleInApp(URL(string: connect)!))
        #expect(router.decide(URL(string: "hearth-voice://meetings")!, isMainFrame: true, userClicked: true, newWindow: false) == .handleInApp(URL(string: "hearth-voice://meetings")!))
        #expect(router.decide(URL(string: "hotsauce-voice://meetings")!, isMainFrame: true, userClicked: true, newWindow: false) == .handleInApp(URL(string: "hotsauce-voice://meetings")!))
        #expect(router.decide(URL(string: "hearth://meetings")!, isMainFrame: true, userClicked: true, newWindow: false) == .cancel)

        #expect(SuiteRouter.deepLinkPath(URL(string: "hearth-voice://meetings/start?event=1")!, scheme: voice.urlScheme, dictateScheme: voice.dictateScheme) == "/meetings/start?event=1")
        #expect(SuiteRouter.deepLinkPath(URL(string: "hearth-voice-dictate://open?path=/dictate")!, scheme: voice.urlScheme, dictateScheme: voice.dictateScheme) == "/dictate")
        #expect(SetupLink.server(from: URL(string: "hearth-voice://setup?server=https://voice.example.com")!, scheme: voice.urlScheme) == server)
        #expect(BrowserSignIn.callback(URL(string: "hearth-voice://auth/callback?state=abc&ticket=tkt_1")!, scheme: voice.urlScheme)?.ticket == "tkt_1")
    }
}
