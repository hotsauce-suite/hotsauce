import CoreAudio
import DictateCore
import Foundation
import os

// Core Audio access to Apple's Bluetooth audio driver (BTAudioHALPlugin) for stereo call mode
// (docs/PLAN-airpods-instant-mic.md, DictateCore/StereoCallMode.swift).
//
// Adapted from Airband by Kaeden Murphy, MIT licence (where to find it: Resources/ThirdPartyNotices.txt):
// the undocumented property codes, the dictionary `btfo` takes, and the zero-stream IOProc that
// holds the mic link ready without reading any audio.
//
// Airband's licence (also in Resources/ThirdPartyNotices.txt, shipped in the app):
//
// MIT License
//
// Copyright (c) 2026 Kaeden Murphy
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

enum BluetoothHeadset {
    /// `'shsp'`: the headset can do stereo call mode.
    static let stereoSupported: AudioObjectPropertySelector = 0x7368_7370
    /// `'shal'`: 0 while a Bluetooth keyboard, mouse or controller blocks stereo call mode.
    static let stereoAllowed: AudioObjectPropertySelector = 0x7368_616C
    /// `'btfo'`: write { "kBluetoothAudioDevicePropertyFormat": 1 } for stereo call mode, 0 for music.
    static let format: AudioObjectPropertySelector = 0x6274_666F
    /// `'avcp'`: the current profile, `'tacl'` (music) or `'tsco'` (call).
    static let profile: AudioObjectPropertySelector = 0x6176_6370
    static let profileMusic: UInt32 = 0x7461_636C
    static let profileCall: UInt32 = 0x7473_636F
    static let formatKey = "kBluetoothAudioDevicePropertyFormat"

    /// A headset's output device (where the driver's properties live) and its mic.
    struct Pair: Equatable {
        let output: AudioDeviceID
        let input: AudioDeviceID
        let inputUID: String
    }

    /// The headset whose mic has this UID, if it's a Bluetooth headset.
    static func pair(inputUID: String) -> Pair? {
        guard let input = AudioInputs.deviceID(uid: inputUID), AudioInputs.isBluetooth(input) else { return nil }
        // The driver publishes its properties on the output side: a related device, the
        // ":input" → ":output" twin, or the same device when it carries both.
        for related in relatedDevices(input) where related != input && streams(related, scope: kAudioObjectPropertyScopeOutput) > 0 {
            if AudioInputs.isBluetooth(related) { return Pair(output: related, input: input, inputUID: inputUID) }
        }
        if inputUID.hasSuffix(":input") {
            let outputUID = String(inputUID.dropLast(":input".count)) + ":output"
            if let output = deviceID(uid: outputUID) { return Pair(output: output, input: input, inputUID: inputUID) }
        }
        if streams(input, scope: kAudioObjectPropertyScopeOutput) > 0 {
            return Pair(output: input, input: input, inputUID: inputUID)
        }
        return nil
    }

    /// The headset whose output device has this UID (for putting right a leftover call mode).
    static func pair(outputUID: String) -> Pair? {
        guard let output = deviceID(uid: outputUID) else { return nil }
        for related in relatedDevices(output) where streams(related, scope: kAudioObjectPropertyScopeInput) > 0 {
            if AudioInputs.isBluetooth(related), let uid = AudioInputs.uid(related) {
                return Pair(output: output, input: related, inputUID: uid)
            }
        }
        if outputUID.hasSuffix(":output") {
            let inputUID = String(outputUID.dropLast(":output".count)) + ":input"
            if let input = deviceID(uid: inputUID) { return Pair(output: output, input: input, inputUID: inputUID) }
        }
        return nil
    }

    static func state(_ pair: Pair) -> HeadsetState {
        let raw = uint32(pair.output, profile)
        let mode: HeadsetState.Profile = raw == profileMusic ? .music : raw == profileCall ? .call : .other
        return HeadsetState(
            stereoSupported: uint32(pair.output, stereoSupported) == 1,
            stereoAllowed: uint32(pair.output, stereoAllowed).map { $0 == 1 },
            formatSettable: settable(pair.output, format),
            profile: mode,
            sampleRate: sampleRate(pair.output),
            inputRunning: isRunning(pair.input),
            outputRunning: pair.output != pair.input && isRunning(pair.output)
        )
    }

    /// The UIDs of connected headset mics that can do stereo call mode now.
    static func stereoReadyInputUIDs(_ inputs: [AudioDeviceInfo]) -> Set<String> {
        Set(inputs.filter { $0.transport == .bluetooth }.compactMap { info in
            guard let pair = pair(inputUID: info.uid), state(pair).canUseStereo else { return nil }
            return info.uid
        })
    }

    @discardableResult
    static func setFormat(_ output: AudioDeviceID, stereoCall: Bool) -> OSStatus {
        var address = AudioObjectPropertyAddress(mSelector: format, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        let dict = [formatKey: NSNumber(value: stereoCall ? 1 : 0)] as NSDictionary as CFDictionary
        var ref = Unmanaged.passUnretained(dict)
        return withExtendedLifetime(dict) {
            withUnsafePointer(to: &ref) {
                AudioObjectSetPropertyData(output, &address, 0, nil, UInt32(MemoryLayout<Unmanaged<CFDictionary>>.size), $0)
            }
        }
    }

    static func isMusic(_ output: AudioDeviceID) -> Bool { uint32(output, profile) == profileMusic }
    static func isCall(_ output: AudioDeviceID) -> Bool { uint32(output, profile) == profileCall }
    static func isRunning(_ device: AudioDeviceID) -> Bool { uint32(device, kAudioDevicePropertyDeviceIsRunningSomewhere) == 1 }
    static func isAlive(_ device: AudioDeviceID) -> Bool { uint32(device, kAudioDevicePropertyDeviceIsAlive) == 1 }

    /// Left and right output volumes (elements 1 and 2), or the main one, for putting back after a switch.
    static func volumes(_ output: AudioDeviceID) -> [Float] {
        let channels = [UInt32(1), 2].compactMap { volume(output, element: $0) }
        if channels.count == 2 { return channels }
        return volume(output, element: kAudioObjectPropertyElementMain).map { [$0] } ?? []
    }

    static func setVolumes(_ output: AudioDeviceID, _ values: [Float]) {
        let elements: [UInt32] = values.count == 2 ? [1, 2] : [kAudioObjectPropertyElementMain]
        for (element, value) in zip(elements, values) {
            var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
            var v = Float32(value)
            AudioObjectSetPropertyData(output, &address, 0, nil, UInt32(MemoryLayout<Float32>.size), &v)
        }
    }

    // MARK: Helpers

    private static func volume(_ device: AudioDeviceID, element: UInt32) -> Float? {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
        guard AudioObjectHasProperty(device, &address) else { return nil }
        var v: Float32 = 0
        var size = UInt32(MemoryLayout<Float32>.size)
        return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &v) == noErr ? v : nil
    }

    private static func uint32(_ device: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        guard device != 0 else { return nil }
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr ? value : nil
    }

    private static func settable(_ device: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> Bool {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var yes: DarwinBoolean = false
        return AudioObjectIsPropertySettable(device, &address, &yes) == noErr && yes.boolValue
    }

    private static func sampleRate(_ device: AudioDeviceID) -> Double {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyNominalSampleRate, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var rate: Float64 = 0
        var size = UInt32(MemoryLayout<Float64>.size)
        return AudioObjectGetPropertyData(device, &address, 0, nil, &size, &rate) == noErr ? rate : 0
    }

    static func streams(_ device: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(device, &address, 0, nil, &size) == noErr else { return 0 }
        return Int(size) / MemoryLayout<AudioStreamID>.size
    }

    private static func relatedDevices(_ device: AudioDeviceID) -> [AudioDeviceID] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyRelatedDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(device, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }

    private static func deviceID(uid: String) -> AudioDeviceID? {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr, size > 0 else { return nil }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return nil }
        return ids.first { AudioInputs.uid($0) == uid }
    }
}

/// Holds a headset's mic link ready with an IOProc that has every stream turned off: the driver
/// keeps the link up, no audio is read, and macOS shows no orange dot. Not thread-safe: used only
/// on `HeadsetReady`'s queue.
final class InputKeeper {
    private(set) var device: AudioDeviceID = 0
    private var proc: AudioDeviceIOProcID?

    var isHolding: Bool { proc != nil }

    @discardableResult
    func hold(_ input: AudioDeviceID) -> Bool {
        // Still holding a live link: nothing to do. A headset that went back in its case and
        // returned keeps its ID but not our IO, so hold it again.
        if device == input, proc != nil, BluetoothHeadset.isAlive(input), BluetoothHeadset.isRunning(input) { return true }
        release()
        var id: AudioDeviceIOProcID?
        guard AudioDeviceCreateIOProcIDWithBlock(&id, input, nil, { _, _, _, _, _ in }) == noErr, let id else { return false }
        guard Self.turnOffStreams(input, id, kAudioObjectPropertyScopeInput),
              Self.turnOffStreams(input, id, kAudioObjectPropertyScopeOutput),
              AudioDeviceStart(input, id) == noErr
        else {
            AudioDeviceDestroyIOProcID(input, id)
            return false
        }
        device = input
        proc = id
        return true
    }

    func release() {
        guard let proc, device != 0 else { return }
        AudioDeviceStop(device, proc)
        AudioDeviceDestroyIOProcID(device, proc)
        self.proc = nil
        device = 0
    }

    /// `kAudioDevicePropertyIOProcStreamUsage` with every `mStreamIsOn` zero.
    private static func turnOffStreams(_ device: AudioDeviceID, _ proc: AudioDeviceIOProcID, _ scope: AudioObjectPropertyScope) -> Bool {
        let count = BluetoothHeadset.streams(device, scope: scope)
        guard count > 0 else { return true }
        // { mIOProc: pointer, mNumberStreams: UInt32, mStreamIsOn: [UInt32] }
        let header = MemoryLayout<UnsafeMutableRawPointer>.size + MemoryLayout<UInt32>.size
        let total = header + count * MemoryLayout<UInt32>.size
        let raw = UnsafeMutableRawPointer.allocate(byteCount: total, alignment: MemoryLayout<UnsafeMutableRawPointer>.alignment)
        defer { raw.deallocate() }
        raw.initializeMemory(as: UInt8.self, repeating: 0, count: total)
        raw.storeBytes(of: proc, toByteOffset: 0, as: AudioDeviceIOProcID.self)
        raw.storeBytes(of: UInt32(count), toByteOffset: MemoryLayout<UnsafeMutableRawPointer>.size, as: UInt32.self)
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyIOProcStreamUsage, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        return AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(total), raw) == noErr
    }
}

/// Keeps newer AirPods in stereo call mode between dictations so their mic starts at once, and
/// puts them back in music mode after `StereoCallMode.holdFor` of quiet, on sleep and on quit.
/// Every `prepare` is matched by one `dictationEnded` (the recorder's teardown).
final class HeadsetReady: @unchecked Sendable {
    static let shared = HeadsetReady()

    /// What the last start did, for `defaults read dev.hotsauce.dictate timings`.
    struct LastStart {
        /// 0 opened as it was (not a headset, unsupported, or another app's call), 1 was already
        /// ready, 2 switched into stereo call mode now, 3 asked but the switch timed out.
        let step: Int
        let ms: Int
    }

    /// The headset this app left in call mode, so a crash or force-quit is put right at the next launch.
    private static let leftoverKey = "headsetHeldOutputUID"

    private let queue = DispatchQueue(label: "dev.hotsauce.dictate.headset", qos: .userInteractive)
    private let keeper = InputKeeper()
    private let logger = Logger(subsystem: "dev.hotsauce.dictate", category: "headset")
    private let lock = NSLock()
    private var _lastStart: LastStart?
    /// Queue-confined from here.
    private var engaged: BluetoothHeadset.Pair?
    private var lastUse: TimeInterval = 0
    private var recording = false
    private var releaseTimer: DispatchSourceTimer?

    var lastStart: LastStart? {
        lock.lock()
        defer { lock.unlock() }
        return _lastStart
    }

    /// Before opening a headset's mic: when it can do stereo call mode, make sure it's in it and
    /// held ready. Blocks the caller (the recorder's control queue) for at most about
    /// `StereoCallMode.enterTimeout` the first time, and not at all once ready.
    func prepare(inputUID: String) {
        let started = ProcessInfo.processInfo.systemUptime
        let step = queue.sync { () -> Int in
            recording = true
            lastUse = ProcessInfo.processInfo.systemUptime
            guard let pair = BluetoothHeadset.pair(inputUID: inputUID) else { return 0 }
            // A different headset than the one held ready: put that one back in music mode first.
            if let held = engaged, held != pair { releaseOnQueue(force: true) }
            let ours = engaged == pair
            switch StereoCallMode.step(for: BluetoothHeadset.state(pair), ours: ours) {
            case .unsupported, .leaveAlone:
                return 0
            case .hold:
                engaged = pair
                keeper.hold(pair.input)
                return 1
            case .resetThenEnter:
                // The driver ignores the switch while the mic has IO running, ours included.
                keeper.release()
                _ = wait(0.3, until: { !BluetoothHeadset.isRunning(pair.input) })
                BluetoothHeadset.setFormat(pair.output, stereoCall: false)
                guard wait(StereoCallMode.leaveTimeout, until: { BluetoothHeadset.isMusic(pair.output) }) else { return 0 }
                return enter(pair)
            case .enter:
                return enter(pair)
            }
        }
        let ms = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
        lock.lock()
        _lastStart = LastStart(step: step, ms: ms)
        lock.unlock()
        logger.log("headset step \(step, privacy: .public) in \(ms, privacy: .public) ms")
    }

    /// The mic opened by the matching `prepare` closed: start the quiet-spell countdown.
    func dictationEnded() {
        queue.async { [self] in
            recording = false
            lastUse = ProcessInfo.processInfo.systemUptime
            guard engaged != nil else { return }
            scheduleRelease(after: StereoCallMode.holdFor)
        }
    }

    /// Back to music mode now (sleep, quit). `wait` blocks until done, for quitting.
    func releaseNow(wait: Bool = false) {
        if wait {
            queue.sync { releaseOnQueue(force: true) }
        } else {
            queue.async { [self] in releaseOnQueue(force: true) }
        }
    }

    /// At launch: a headset this app left in call mode (it crashed or was force-quit) goes back
    /// to music mode, unless another app is using its mic.
    func releaseLeftover() {
        guard let uid = UserDefaults.standard.string(forKey: Self.leftoverKey) else { return }
        queue.async { [self] in
            UserDefaults.standard.removeObject(forKey: Self.leftoverKey)
            guard engaged == nil, let pair = BluetoothHeadset.pair(outputUID: uid),
                  BluetoothHeadset.isCall(pair.output), !BluetoothHeadset.isRunning(pair.input)
            else { return }
            BluetoothHeadset.setFormat(pair.output, stereoCall: false)
            logger.log("headset left in call mode last time, back to music mode")
        }
    }

    // MARK: Queue-confined

    /// 2 when in stereo call mode and held, 3 when the switch was asked for but didn't land in time,
    /// 0 when the driver refused it.
    private func enter(_ pair: BluetoothHeadset.Pair) -> Int {
        let before = BluetoothHeadset.volumes(pair.output)
        guard BluetoothHeadset.setFormat(pair.output, stereoCall: true) == noErr else { return 0 }
        engaged = pair
        remember(pair)
        guard wait(StereoCallMode.enterTimeout, until: { BluetoothHeadset.isCall(pair.output) }) else {
            logger.log("headset didn't reach call mode in time")
            return 3
        }
        holdVolumes(before, on: pair)
        // The driver finishes reconfiguring just after it reports call mode.
        usleep(60_000)
        keeper.hold(pair.input)
        return 2
    }

    /// `force` (sleep, quit, another headset): switch back even if another app has the mic open.
    /// Otherwise wait for it to finish, because the driver ignores the switch while the mic has IO.
    private func releaseOnQueue(force: Bool) {
        releaseTimer?.cancel()
        releaseTimer = nil
        keeper.release()
        guard let pair = engaged else { return }
        guard BluetoothHeadset.isAlive(pair.output) else {
            engaged = nil
            forget()
            return
        }
        let idle = wait(0.3, until: { !BluetoothHeadset.isRunning(pair.input) })
        if !idle, !force {
            // Another app (a call, a meeting recording) has the mic: try again later.
            scheduleRelease(after: 30)
            return
        }
        engaged = nil
        forget()
        usleep(60_000)
        // Whatever the volume is now, including changes made while held, carries back to music.
        let before = BluetoothHeadset.volumes(pair.output)
        BluetoothHeadset.setFormat(pair.output, stereoCall: false)
        if wait(StereoCallMode.leaveTimeout, until: { BluetoothHeadset.isMusic(pair.output) }) {
            holdVolumes(before, on: nil, output: pair.output)
        }
        logger.log("headset back in music mode")
    }

    private func scheduleRelease(after seconds: TimeInterval) {
        releaseTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + seconds)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            self.releaseTimer = nil
            guard !self.recording else { return } // dictationEnded schedules it again
            let quietFor = ProcessInfo.processInfo.systemUptime - self.lastUse
            if StereoCallMode.shouldRelease(lastUse: self.lastUse, now: ProcessInfo.processInfo.systemUptime, recording: false) {
                self.releaseOnQueue(force: false)
            } else {
                self.scheduleRelease(after: max(1, StereoCallMode.holdFor - quietFor))
            }
        }
        releaseTimer = timer
        timer.resume()
    }

    /// Puts `saved` back now and again as the driver settles (it can push its own cached call
    /// level a little after switching): at 0.25, 0.6 and 0.95 s. `on`: only while that headset
    /// is still the one held.
    private func holdVolumes(_ saved: [Float], on pair: BluetoothHeadset.Pair?, output: AudioDeviceID? = nil) {
        guard let output = output ?? pair?.output else { return }
        let restore = { [self] in
            if let pair, engaged != pair { return }
            if let values = StereoCallMode.volumesToRestore(saved: saved, now: BluetoothHeadset.volumes(output)) {
                BluetoothHeadset.setVolumes(output, values)
            }
        }
        restore()
        for delay in [0.25, 0.6, 0.95] {
            queue.asyncAfter(deadline: .now() + delay, execute: restore)
        }
    }

    private func remember(_ pair: BluetoothHeadset.Pair) {
        if let uid = AudioInputs.uid(pair.output) { UserDefaults.standard.set(uid, forKey: Self.leftoverKey) }
    }

    private func forget() {
        UserDefaults.standard.removeObject(forKey: Self.leftoverKey)
    }

    private func wait(_ timeout: TimeInterval, until done: () -> Bool) -> Bool {
        let end = ProcessInfo.processInfo.systemUptime + timeout
        while ProcessInfo.processInfo.systemUptime < end {
            if done() { return true }
            usleep(20_000)
        }
        return done()
    }
}
