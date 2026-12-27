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
        let first = policy.shouldFire("one", mode: .clean)
        let whileInFlight = policy.shouldFire("one two", mode: .clean)
        let stillInFlight = policy.shouldFire("one two three", mode: .clean)
        #expect(first)
        #expect(!whileInFlight)
        #expect(!stillInFlight)
        #expect(policy.fired == 1)
        let askAgain = policy.settled()
        #expect(askAgain)
        let newest = policy.shouldFire("one two three", mode: .clean)
        #expect(newest)
        #expect(policy.fired == 2)
        let askAgainAfter = policy.settled()
        #expect(!askAgainAfter)
    }

    @Test func skipsWordsItAlreadyCleaned() {
        var policy = SpeculationPolicy()
        let first = policy.shouldFire("same words", mode: .clean)
        #expect(first)
        _ = policy.settled()
        let again = policy.shouldFire("same words", mode: .clean)
        #expect(!again)
        #expect(policy.fired == 1)
    }

    @Test func neverFiresInWriteItOutOrLiteral() {
        var policy = SpeculationPolicy()
        let voice = policy.shouldFire("some words", mode: .voice)
        let literal = policy.shouldFire("some words", mode: .literal)
        #expect(!voice)
        #expect(!literal)
        #expect(policy.fired == 0)
        #expect(!policy.inFlight)
    }
}
