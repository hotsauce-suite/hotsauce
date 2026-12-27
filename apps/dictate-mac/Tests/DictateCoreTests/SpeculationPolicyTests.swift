import Testing
@testable import DictateCore

@Suite struct SpeculationPolicyTests {
    @Test func firesAtMostFourTimesForSixFinals() {
        var policy = SpeculationPolicy()
        var fires = 0
        for i in 1...6 {
            if policy.shouldFire("words \(i)", mode: .clean) {
                fires += 1
                _ = policy.settled()
            }
        }
        #expect(fires == 4)
        #expect(policy.fired == SpeculationPolicy.maxPerDictation)
    }

    @Test func waitsForTheOneInFlightThenFiresOnceWithTheNewestWords() {
        var policy = SpeculationPolicy()
        #expect(policy.shouldFire("one", mode: .clean))
        #expect(!policy.shouldFire("one two", mode: .clean))
        #expect(!policy.shouldFire("one two three", mode: .clean))
        #expect(policy.fired == 1)
        #expect(policy.settled())
        #expect(policy.shouldFire("one two three", mode: .clean))
        #expect(policy.fired == 2)
        #expect(!policy.settled())
    }

    @Test func skipsWordsItAlreadyCleaned() {
        var policy = SpeculationPolicy()
        #expect(policy.shouldFire("same words", mode: .clean))
        _ = policy.settled()
        #expect(!policy.shouldFire("same words", mode: .clean))
        #expect(policy.fired == 1)
    }

    @Test func neverFiresInWriteItOutOrLiteral() {
        var policy = SpeculationPolicy()
        #expect(!policy.shouldFire("some words", mode: .voice))
        #expect(!policy.shouldFire("some words", mode: .literal))
        #expect(policy.fired == 0)
        #expect(!policy.inFlight)
    }
}
