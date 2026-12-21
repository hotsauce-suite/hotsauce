import AudioToolbox
import CoreAudio
import DictateCore
import Foundation

/// The Mac's microphones and audio route inspection, for Settings → This Mac → Microphone for
/// dictation (docs/PLAN-one-settings.md R14), Recorder's single-pass input resolution, and the
/// hardware audio probe. Devices are named by their UID, which stays the same across restarts
/// and replugging, unlike their AudioDeviceID.
enum AudioInputs {
    /// Snapshot of the Mac's default output route, with anonymous transport type (never serial numbers).
    struct OutputSnapshot: Sendable {
        let transport: AudioTransport
        let sampleRate: Double?
        let channels: Int?
        let volume: Float?
        let balance: Float?

        var json: [String: Any] {
            [
                "transport": transport.rawValue,
                "sampleRate": sampleRate ?? NSNull(),
                "channels": channels ?? NSNull(),
                "volume": volume.map { Double($0) } ?? NSNull(),
                "balance": balance.map { Double($0) } ?? NSNull(),
            ]
        }
    }

    /// Every device with an input stream, in the order Core Audio lists them.
    static func all() -> [MacSettingsBridge.Microphone] {
        availableInputs().map { MacSettingsBridge.Microphone(id: $0.uid, name: $0.name) }
    }

    /// Single-pass Core Audio snapshot of every connected input device with its UID, name and transport.
    static func availableInputs() -> [AudioDeviceInfo] {
        deviceIDs().compactMap { id in
            guard hasInput(id), let uid = string(id, kAudioDevicePropertyDeviceUID) else { return nil }
            let name = string(id, kAudioObjectPropertyName) ?? uid
            return AudioDeviceInfo(uid: uid, name: name, transport: transport(id))
        }
    }

    /// Resolves the microphone to open in one Core Audio pass, applying `InputPolicy`.
    static func resolveInput(preferredUID: String?, lidClosed: Bool) -> InputResolution {
        let priority = preferredUID.flatMap { $0.isEmpty ? nil : [$0] } ?? []
        return resolveInput(priorityUIDs: priority, lidClosed: lidClosed)
    }

    /// Resolves the best connected microphone from an ordered priority list (`priorityUIDs`).
    static func resolveInput(priorityUIDs: [String], lidClosed: Bool) -> InputResolution {
        let available = availableInputs()
        let defaultUID = defaultInput().flatMap { string($0, kAudioDevicePropertyDeviceUID) }
        // Newer AirPods can switch to stereo call mode, which `HeadsetReady` keeps ready between
        // dictations, so the Mac's default headset is worth using (docs/PLAN-airpods-instant-mic.md).
        // Only read when it matters: "Mac's default" with a Bluetooth default (this runs on every press).
        let defaultIsBluetooth = available.first { $0.uid == defaultUID }?.transport == .bluetooth
        let stereoReady = priorityUIDs.isEmpty && defaultIsBluetooth
            ? BluetoothHeadset.stereoReadyInputUIDs(available.filter { $0.uid == defaultUID }) : []
        return InputPolicy.resolve(
            priorityUIDs: priorityUIDs, available: available, defaultUID: defaultUID, lidClosed: lidClosed, stereoReadyUIDs: stereoReady
        )
    }

    /// A device's UID, which stays the same across restarts.
    static func uid(_ id: AudioDeviceID) -> String? {
        string(id, kAudioDevicePropertyDeviceUID)
    }

    /// The device with this UID, while it's connected.
    static func deviceID(uid: String) -> AudioDeviceID? {
        deviceIDs().first { hasInput($0) && string($0, kAudioDevicePropertyDeviceUID) == uid }
    }

    /// The Mac's default input now.
    static func defaultInput() -> AudioDeviceID? {
        defaultDevice(selector: kAudioHardwarePropertyDefaultInputDevice)
    }

    /// The Mac's default output now.
    static func defaultOutput() -> AudioDeviceID? {
        defaultDevice(selector: kAudioHardwarePropertyDefaultOutputDevice)
    }

    /// UID of the current default output device (for same-device volume restore guards).
    static func defaultOutputUID() -> String? {
        defaultOutput().flatMap { string($0, kAudioDevicePropertyDeviceUID) }
    }

    /// Current default output route properties for diagnostics (anonymous transport, rate, channels, volume, balance).
    static func outputSnapshot() -> OutputSnapshot? {
        guard let id = defaultOutput() else { return nil }
        return OutputSnapshot(
            transport: transport(id),
            sampleRate: nominalSampleRate(id),
            channels: outputChannels(id),
            volume: outputFloat(id, selector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume),
            balance: outputFloat(id, selector: kAudioHardwareServiceDeviceProperty_VirtualMainBalance)
        )
    }

    /// How the device is connected (kAudioDeviceTransportType…), or nil when it won't say.
    static func transportType(_ id: AudioDeviceID) -> UInt32? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyTransportType, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
        )
        var value = UInt32(0)
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }

    static func transport(_ id: AudioDeviceID) -> AudioTransport {
        guard let type = transportType(id) else { return .other }
        switch type {
        case kAudioDeviceTransportTypeUSB: return .usb
        case kAudioDeviceTransportTypeBuiltIn: return .builtIn
        case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return .bluetooth
        case kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate: return .virtual
        default: return .other
        }
    }

    /// AirPods and other Bluetooth headsets (docs/PLAN-dictate-polish.md, R8).
    static func isBluetooth(_ id: AudioDeviceID) -> Bool {
        transport(id) == .bluetooth
    }

    /// The Mac's own microphone (docs/PLAN-dictate-polish.md, R13).
    static func isBuiltIn(_ id: AudioDeviceID) -> Bool {
        transport(id) == .builtIn
    }

    private static func defaultDevice(selector: AudioObjectPropertySelector) -> AudioDeviceID? {
        var address = AudioObjectPropertyAddress(
            mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
        )
        var id = AudioDeviceID(0)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &id) == noErr, id != 0 else { return nil }
        return id
    }

    private static func nominalSampleRate(_ id: AudioDeviceID) -> Double? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyNominalSampleRate, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
        )
        guard AudioObjectHasProperty(id, &address) else { return nil }
        var rate = Float64(0)
        var size = UInt32(MemoryLayout<Float64>.size)
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &rate) == noErr ? rate : nil
    }

    private static func outputChannels(_ id: AudioDeviceID) -> Int? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &address, 0, nil, &size) == noErr, size > 0 else { return nil }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { raw.deallocate() }
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, raw) == noErr else { return nil }
        let list = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
        let total = list.reduce(0) { $0 + Int($1.mNumberChannels) }
        return total > 0 ? total : nil
    }

    private static func outputFloat(_ id: AudioDeviceID, selector: AudioObjectPropertySelector) -> Float? {
        var address = AudioObjectPropertyAddress(
            mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain
        )
        guard AudioObjectHasProperty(id, &address) else { return nil }
        var value = Float32(0)
        var size = UInt32(MemoryLayout<Float32>.size)
        return AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr ? value : nil
    }

    private static func deviceIDs() -> [AudioDeviceID] {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    private static func hasInput(_ id: AudioDeviceID) -> Bool {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeInput, mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        return AudioObjectGetPropertyDataSize(id, &address, 0, nil, &size) == noErr && size > 0
    }

    private static func string(_ id: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> String? {
        var address = AudioObjectPropertyAddress(
            mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
        )
        var value: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &value) == noErr, let value else { return nil }
        return value.takeRetainedValue() as String
    }
}
