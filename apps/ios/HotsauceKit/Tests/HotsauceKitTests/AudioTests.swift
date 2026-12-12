import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I5.
@Suite struct AudioTests {
    @Test func makesA16kMonoWav() {
        let wav = WAV.encode(samples: [0, 32767, -32768])
        #expect(wav.count == WAV.headerBytes + 6)
        #expect(String(decoding: wav.prefix(4), as: UTF8.self) == "RIFF")
        #expect(String(decoding: wav[8..<12], as: UTF8.self) == "WAVE")
        let rate = wav[24..<28].enumerated().reduce(0) { $0 | (Int($1.element) << (8 * $1.offset)) }
        #expect(rate == 16_000)
        #expect(wav[22] == 1) // mono
    }

    @Test(arguments: [48_000.0, 44_100.0, 24_000.0, 16_000.0])
    func resamplesAnyRateTo16k(_ rate: Double) {
        let seconds = 1.0
        let input = (0..<Int(rate * seconds)).map { Float(sin(Double($0) * 2 * .pi * 440 / rate)) * 0.5 }
        let resampler = StreamingResampler(inputRate: rate)
        var out: [Int16] = []
        for start in stride(from: 0, to: input.count, by: 1024) {
            out += resampler.process(Array(input[start..<min(input.count, start + 1024)]))
        }
        out += resampler.finish()
        #expect(abs(out.count - 16_000) <= 2)
        #expect(out.map { abs(Int($0)) }.max()! > 10_000)
    }

    @Test func mixesStereoToMono() {
        #expect(StreamingResampler.downmix([[1, 0], [0, 1]]) == [0.5, 0.5])
    }
}
