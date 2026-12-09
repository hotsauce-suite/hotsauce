import AVFoundation
import CoreMedia
import DictateCore

/// The microphone, converted as it records to 16 kHz mono Int16 in memory. A new capture session
/// per dictation, so a microphone plugged in since the last one is the one used.
///
/// AVCaptureSession, not AVAudioEngine (docs/PLAN-fast-shortcut.md, R6): the engine pairs the mic
/// with the Mac's sound output, and while a Bluetooth headset is that output (16 kHz call mode) it
/// got no audio at all from any other mic (a Logitech BRIO, the MacBook's own), measured Dec 9.
/// Capture gets every mic, first audio in 140 to 250 ms. Starting and stopping happen on a queue
/// of their own, so the main thread never waits for the device.
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    enum RecorderError: LocalizedError {
        case noMicrophone

        var errorDescription: String? { "No microphone is available." }
    }

    /// The level (0…1) of each block as it arrives, on the main thread.
    var onLevel: ((Float) -> Void)?
    /// Each block of converted 16 kHz samples as it is ready, on the capture queue (for streaming).
    var onSamples: (([Int16]) -> Void)?
    /// The mic is on: the recording's first block arrived (it may still be quiet), with the name
    /// of the mic that sent it. On the main thread, once per recording.
    var onFirstAudio: ((String) -> Void)?
    /// The mic failed or sent nothing for `noAudioAfter` seconds: on the main thread, at most once
    /// per recording. Capture reports failures by notification, never by throwing.
    var onNoAudio: (() -> Void)?
    static let noAudioAfter: TimeInterval = 2.5

    /// The microphone picked in Settings → This Mac, by its UID; nil (or one that's unplugged)
    /// records from the Mac's default input.
    var preferredInput: () -> String? = { nil }

    private var session: AVCaptureSession?
    /// Made at the first block, from the rate the device actually delivers.
    private var resampler: StreamingResampler?
    private var samples: [Int16] = []
    private var recording = false
    private var heardFirst = false
    private var toldNoAudio = false
    /// The output of the recording now under way: blocks from a session still stopping are dropped.
    private var activeOutput: AVCaptureOutput?
    private var deviceName = "Microphone"
    private var observers: [NSObjectProtocol] = []
    private let lock = NSLock()
    /// Starts and stops the session, in order, off the main thread.
    private let control = DispatchQueue(label: "dev.hotsauce.dictate.mic", qos: .userInteractive)
    /// Where the audio arrives.
    private let audio = DispatchQueue(label: "dev.hotsauce.dictate.mic.audio", qos: .userInteractive)

    var isRecording: Bool { session != nil }

    /// Seconds recorded so far.
    var duration: TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return TimeInterval(samples.count) / 16_000
    }

    /// The mic dictation would use now: the picked one if it's plugged in, else the default.
    static func device(uid: String?) -> AVCaptureDevice? {
        if let uid, let picked = AVCaptureDevice(uniqueID: uid) { return picked }
        return AVCaptureDevice.default(for: .audio)
    }

    func start() throws {
        cancel()
        guard let device = Self.device(uid: preferredInput()) else { throw RecorderError.noMicrophone }
        let session = AVCaptureSession()
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw RecorderError.noMicrophone }
        session.addInput(input)
        let output = AVCaptureAudioDataOutput()
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsNonInterleaved: false,
        ]
        output.setSampleBufferDelegate(self, queue: audio)
        guard session.canAddOutput(output) else { throw RecorderError.noMicrophone }
        session.addOutput(output)
        lock.lock()
        samples = []
        samples.reserveCapacity(16_000 * 30)
        resampler = nil
        recording = true
        heardFirst = false
        toldNoAudio = false
        activeOutput = output
        deviceName = device.localizedName
        lock.unlock()
        self.session = session
        let center = NotificationCenter.default
        observers = [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification].map {
            center.addObserver(forName: $0, object: session, queue: .main) { [weak self] _ in self?.reportNoAudio(output) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.noAudioAfter) { [weak self] in self?.reportNoAudio(output) }
        control.async { session.startRunning() }
    }

    /// On main: tells `onNoAudio` once, if `output`'s recording is still under way and silent.
    private func reportNoAudio(_ output: AVCaptureOutput) {
        lock.lock()
        let tell = recording && activeOutput === output && !heardFirst && !toldNoAudio
        if tell { toldNoAudio = true }
        lock.unlock()
        if tell { onNoAudio?() }
    }

    /// Stops and returns everything recorded.
    func stop() -> [Int16] {
        guard let session else { return [] }
        self.session = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        control.async { session.stopRunning() }
        lock.lock()
        defer { lock.unlock() }
        recording = false
        activeOutput = nil
        let tail = resampler?.finish() ?? []
        resampler = nil
        onSamples?(tail)
        samples.append(contentsOf: tail)
        let out = samples
        samples = []
        return out
    }

    func cancel() {
        _ = stop()
    }

    // MARK: AVCaptureAudioDataOutputSampleBufferDelegate

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let (mono, rate) = Self.mono(sampleBuffer), !mono.isEmpty else { return }
        lock.lock()
        guard recording, output === activeOutput else {
            lock.unlock()
            return
        }
        let resampler = self.resampler ?? StreamingResampler(inputRate: rate)
        self.resampler = resampler
        let converted = resampler.process(mono)
        samples.append(contentsOf: converted)
        // Under the lock, so the stream gets blocks in order and none after `stop`'s tail.
        onSamples?(converted)
        let first = !heardFirst
        heardFirst = true
        let name = deviceName
        lock.unlock()
        let level = StreamingResampler.level(mono)
        DispatchQueue.main.async { [weak self] in
            if first { self?.onFirstAudio?(name) }
            self?.onLevel?(level)
        }
    }

    /// The block as mono floats, with its sample rate: 16 kHz mono float as asked, or whatever the
    /// device gave if it didn't follow the settings (float or 16-bit, any number of channels).
    static func mono(_ sampleBuffer: CMSampleBuffer) -> ([Float], Double)? {
        guard let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mFormatID == kAudioFormatLinearPCM, format.mSampleRate > 0,
              let block = CMSampleBufferGetDataBuffer(sampleBuffer)
        else { return nil }
        let length = CMBlockBufferGetDataLength(block)
        var bytes = [UInt8](repeating: 0, count: length)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &bytes) == kCMBlockBufferNoErr else { return nil }
        let channels = max(Int(format.mChannelsPerFrame), 1)
        let isFloat = format.mFormatFlags & kAudioFormatFlagIsFloat != 0
        let nonInterleaved = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0
        let values: [Float] = bytes.withUnsafeBytes { raw in
            if isFloat, format.mBitsPerChannel == 32 {
                return Array(raw.bindMemory(to: Float.self))
            }
            if !isFloat, format.mBitsPerChannel == 16 {
                return raw.bindMemory(to: Int16.self).map { Float($0) / 32_768 }
            }
            return []
        }
        guard !values.isEmpty else { return nil }
        if channels == 1 { return (values, format.mSampleRate) }
        let frames = values.count / channels
        if nonInterleaved {
            let perChannel = (0..<channels).map { c in Array(values[(c * frames)..<((c + 1) * frames)]) }
            return (StreamingResampler.downmix(perChannel), format.mSampleRate)
        }
        let mono = (0..<frames).map { frame in
            var sum: Float = 0
            for c in 0..<channels { sum += values[frame * channels + c] }
            return sum / Float(channels)
        }
        return (mono, format.mSampleRate)
    }
}
