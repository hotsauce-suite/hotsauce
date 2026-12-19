import Foundation
import Testing
@testable import DictateCore

/// docs/PLAN-webcam-mic-wake.md
@Suite struct WebcamMicTests {
    private let cameras = [
        WebcamMic.Camera(id: "facetime", name: "FaceTime HD Camera"),
        WebcamMic.Camera(id: "virtual", name: "Insta360 Virtual Camera"),
        WebcamMic.Camera(id: "link", name: "Insta360 Link 2"),
        WebcamMic.Camera(id: "brio", name: "Logitech BRIO"),
        WebcamMic.Camera(id: "studio", name: "Studio Display Camera"),
    ]

    @Test func findsTheCameraInTheSameBoxAsTheMic() {
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .usb, cameras: cameras)?.id == "link")
        #expect(WebcamMic.camera(forMic: "Logitech BRIO", transport: .usb, cameras: cameras)?.id == "brio")
        #expect(WebcamMic.camera(forMic: "Studio Display Microphone", transport: .usb, cameras: cameras)?.id == "studio")
    }

    @Test func kindWordsAndPunctuationDontMatter() {
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2 Microphone", transport: .usb, cameras: cameras)?.id == "link")
        #expect(WebcamMic.camera(forMic: "insta360-link-2 (audio)", transport: .usb, cameras: cameras)?.id == "link")
    }

    @Test func aLongerNameInTheSameFamilyStillMatches() {
        let pro = [WebcamMic.Camera(id: "pro", name: "Insta360 Link 2 Pro")]
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .usb, cameras: pro)?.id == "pro")
    }

    @Test func anExactNameWinsOverALongerOneListedEarlier() {
        let two = [
            WebcamMic.Camera(id: "pro", name: "Insta360 Link 2 Pro"),
            WebcamMic.Camera(id: "plain", name: "Insta360 Link 2"),
        ]
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .usb, cameras: two)?.id == "plain")
    }

    @Test func identicalModelsRequireAChoiceRegardlessOfEnumerationOrder() {
        let left = WebcamMic.Camera(id: "A", name: "Insta360 Link 2")
        let right = WebcamMic.Camera(id: "B", name: "Insta360 Link 2")
        for devices in [[left, right], [right, left]] {
            for mic in ["Insta360 Link 2", "Insta360 Link"] {
                #expect(WebcamMic.camera(forMic: mic, transport: .usb, cameras: devices) == nil)
                #expect(WebcamMic.candidates(forMic: mic, transport: .usb, cameras: devices) == [left, right])
                #expect(WebcamMic.candidates(forMic: mic, uid: "B", transport: .usb, cameras: devices) == [right])
            }
        }
        #expect(WebcamMic.camera(forMic: left.name, transport: .usb, cameras: [left, left]) == left)
    }

    @Test func neverAVirtualCamera() {
        let onlyVirtual = [WebcamMic.Camera(id: "virtual", name: "Insta360 Link 2 Virtual Camera")]
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .usb, cameras: onlyVirtual) == nil)
    }

    @Test func genericDeviceNamesNeverMatchUnrelatedCameras() {
        let generic = [
            WebcamMic.Camera(id: "usb", name: "USB Video Device"),
            WebcamMic.Camera(id: "hd", name: "HD Webcam C920"),
        ]
        #expect(WebcamMic.camera(forMic: "USB Audio Device", transport: .usb, cameras: generic) == nil)
        #expect(WebcamMic.camera(forMic: "USB Audio", transport: .usb, cameras: generic) == nil)
        #expect(WebcamMic.camera(forMic: "HD Webcam C270", transport: .usb, cameras: generic) == nil)
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .usb, cameras: []) == nil)
    }

    @Test func aMicThatIsntAWebcamHasNoCamera() {
        #expect(WebcamMic.camera(forMic: "Blue Yeti", transport: .usb, cameras: cameras) == nil)
        #expect(WebcamMic.camera(forMic: "Microphone", transport: .usb, cameras: cameras) == nil)
        // One shared word ("Insta360") is not the same box.
        #expect(WebcamMic.camera(forMic: "Insta360 Mic Air", transport: .usb, cameras: cameras) == nil)
    }

    @Test func neverTheMacsOwnMicABluetoothHeadsetOrAVirtualDevice() {
        let same = [WebcamMic.Camera(id: "x", name: "Insta360 Link 2")]
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .builtIn, cameras: same) == nil)
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .bluetooth, cameras: same) == nil)
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .virtual, cameras: same) == nil)
        #expect(WebcamMic.camera(forMic: "Insta360 Link 2", transport: .other, cameras: same)?.id == "x")
    }

    @Test func wakeDecisionProtectsSlowMicsAndBrokenSessions() {
        // Early check: wakes digital silence, ignores a slow mic that hasn't sent a buffer yet.
        #expect(WebcamMic.shouldWake(sessionArmed: true, heardBuffer: true, heardUsable: false, atNoAudioTimeout: false))
        #expect(!WebcamMic.shouldWake(sessionArmed: true, heardBuffer: false, heardUsable: false, atNoAudioTimeout: false))
        // At no-audio timeout: wakes a dead stream too, as long as the mic session actually armed.
        #expect(WebcamMic.shouldWake(sessionArmed: true, heardBuffer: false, heardUsable: false, atNoAudioTimeout: true))
        // Never wakes if the mic failed to open or already heard usable audio.
        #expect(!WebcamMic.shouldWake(sessionArmed: false, heardBuffer: false, heardUsable: false, atNoAudioTimeout: true))
        #expect(!WebcamMic.shouldWake(sessionArmed: true, heardBuffer: true, heardUsable: true, atNoAudioTimeout: true))
    }

    @Test func graceWindowAndFailureReportingRespectNoAudioDeadline() {
        #expect(!WebcamMic.isWaking(now: 10, wakeUntil: nil))
        #expect(WebcamMic.isWaking(now: 10, wakeUntil: 14))
        #expect(!WebcamMic.isWaking(now: 13.96, wakeUntil: 14))
        #expect(!WebcamMic.isWaking(now: 15, wakeUntil: 14))

        // Failed early wake (e.g. remembered camera unplugged at 0.3 s) waits for the normal 2.5 s timer.
        #expect(!WebcamMic.shouldReportAfterWakeFailure(now: 10.3, takeStart: 10, noAudioAfter: 2.5))
        // Failed wake after 2.5 s reports immediately.
        #expect(WebcamMic.shouldReportAfterWakeFailure(now: 12.5, takeStart: 10, noAudioAfter: 2.5))
    }

    @Test func remembersMicsThatNeededTheirCamera() throws {
        let suite = "WebcamMicTests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(!WebcamMic.needsWake("link-uid", in: defaults))
        WebcamMic.remember("link-uid", in: defaults)
        WebcamMic.remember("link-uid", in: defaults)
        #expect(WebcamMic.needsWake("link-uid", in: defaults))
        #expect(!WebcamMic.needsWake("other-uid", in: defaults))
        #expect(WebcamMic.remembered(in: defaults) == ["link-uid"], "remembered once")
    }

    @Test func keepsOnlyTheNewestFew() throws {
        let suite = "WebcamMicTests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        for i in 0..<(WebcamMic.rememberedLimit + 3) { WebcamMic.remember("mic-\(i)", in: defaults) }
        #expect(WebcamMic.remembered(in: defaults).count == WebcamMic.rememberedLimit)
        #expect(!WebcamMic.needsWake("mic-0", in: defaults))
        #expect(WebcamMic.needsWake("mic-\(WebcamMic.rememberedLimit + 2)", in: defaults))
    }
}
