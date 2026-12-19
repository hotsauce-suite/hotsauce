import Testing
@testable import DictateCore

@Suite struct InputPolicyTests {
    let brio = AudioDeviceInfo(uid: "usb-brio", name: "Logitech BRIO", transport: .usb)
    let bose = AudioDeviceInfo(uid: "bt-bose", name: "Bose QuietComfort", transport: .bluetooth)
    let builtIn = AudioDeviceInfo(uid: "builtin-mic", name: "MacBook Pro Microphone", transport: .builtIn)

    @Test func opensPinnedUSBMicEvenWhenBluetoothIsSystemDefault() {
        let resolution = InputPolicy.resolve(
            preferredUID: brio.uid,
            available: [bose, brio, builtIn],
            defaultUID: bose.uid,
            lidClosed: true
        )
        #expect(resolution == .selected(brio))
    }

    @Test func refusesSilentBluetoothTakeoverWhenPinnedMicIsDisconnectedWithLidClosed() {
        let resolution = InputPolicy.resolve(
            preferredUID: brio.uid,
            available: [bose, builtIn],
            defaultUID: bose.uid,
            lidClosed: true
        )
        #expect(resolution == .unavailable(message: InputPolicy.pinnedUnavailableMessage))
    }

    @Test func fallsBackVisiblyToBuiltInWhenPinnedMicIsDisconnectedWithLidOpen() {
        let resolution = InputPolicy.resolve(
            preferredUID: brio.uid,
            available: [bose, builtIn],
            defaultUID: bose.uid,
            lidClosed: false
        )
        #expect(resolution == .fallback(builtIn, reason: "Saved mic disconnected — using MacBook Pro Microphone"))
    }

    @Test func honorsExplicitBluetoothSelection() {
        #expect(
            InputPolicy.resolve(preferredUID: bose.uid, available: [bose, brio], defaultUID: brio.uid, lidClosed: true)
                == .selected(bose)
        )
    }

    // An AirPods default would switch into call mode on every start (1 to 3 s): dictate with a
    // mic that opens at once and leave the headset as speakers.
    @Test func macsDefaultBluetoothHeadsetUsesBuiltInMicWithLidOpen() {
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [bose, brio, builtIn], defaultUID: bose.uid, lidClosed: false)
                == .selected(builtIn)
        )
    }

    @Test func macsDefaultBluetoothHeadsetUsesUSBMicWithLidClosed() {
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [bose, builtIn, brio], defaultUID: bose.uid, lidClosed: true)
                == .selected(brio)
        )
    }

    @Test func macsDefaultBluetoothHeadsetIsUsedWhenNoOtherMicCanOpen() {
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [bose, builtIn], defaultUID: bose.uid, lidClosed: true)
                == .selected(bose)
        )
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [bose], defaultUID: bose.uid, lidClosed: false)
                == .selected(bose)
        )
    }

    // Newer AirPods are kept ready in stereo call mode, so their own mic starts at once.
    @Test func macsDefaultStereoReadyHeadsetIsUsed() {
        let airPods = AudioDeviceInfo(uid: "bt-airpods", name: "AirPods Pro", transport: .bluetooth)
        #expect(
            InputPolicy.resolve(
                preferredUID: nil,
                available: [airPods, builtIn],
                defaultUID: airPods.uid,
                lidClosed: false,
                stereoReadyUIDs: [airPods.uid]
            ) == .selected(airPods)
        )
        #expect(
            InputPolicy.resolve(
                preferredUID: nil,
                available: [bose, airPods, builtIn],
                defaultUID: bose.uid,
                lidClosed: false,
                stereoReadyUIDs: [airPods.uid]
            ) == .selected(builtIn)
        )
    }

    @Test func macsDefaultNonBluetoothMicIsHonored() {
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [bose, brio, builtIn], defaultUID: brio.uid, lidClosed: false)
                == .selected(brio)
        )
    }

    @Test func reportsNoMicrophoneWhenNoneConnected() {
        #expect(
            InputPolicy.resolve(preferredUID: nil, available: [], defaultUID: nil, lidClosed: false)
                == .unavailable(message: InputPolicy.noMicrophoneMessage)
        )
    }
}
