import Testing
@testable import DictateCore

/// docs/PLAN-dictate-paste-once.md
@Suite struct PasteOnceTests {
    // R1: a finished dictation can't paste twice.
    @Test func aFinishedDictationPastesOnlyOnce() {
        var once = PasteOnce()
        let dictation = once.begin()
        let first = once.claim(dictation)
        let second = once.claim(dictation)
        let third = once.claim(dictation)
        #expect(first)
        #expect(!second, "a second paste of the same dictation is refused")
        #expect(!third)
    }

    @Test func eachNewDictationPastesOnce() {
        var once = PasteOnce()
        let first = once.begin()
        let second = once.begin()
        #expect(first != second)
        let claimSecond = once.claim(second)
        // The earlier one can still land (it was slower), once.
        let claimFirst = once.claim(first)
        let replayFirst = once.claim(first)
        let replaySecond = once.claim(second)
        #expect(claimSecond)
        #expect(claimFirst)
        #expect(!replayFirst)
        #expect(!replaySecond)
    }

    @Test func aNumberThatWasNeverHandedOutNeverPastes() {
        var once = PasteOnce()
        let zero = once.claim(0)
        let one = once.claim(1)
        _ = once.begin()
        let two = once.claim(2)
        #expect(!zero)
        #expect(!one)
        #expect(!two)
    }

    @Test func oldDictationsStayRefusedAfterManyMore() {
        var once = PasteOnce()
        let first = once.begin()
        let firstClaim = once.claim(first)
        #expect(firstClaim)
        for _ in 0..<200 {
            let nextClaim = once.claim(once.begin())
            #expect(nextClaim)
        }
        let replayFirst = once.claim(first)
        #expect(!replayFirst)
    }

    @Test func everyDictationPastesExactlyOnceHoweverTheTriesInterleave() {
        var generator = SystemRandomNumberGenerator()
        for _ in 0..<50 {
            var once = PasteOnce()
            let dictations = (0..<10).map { _ in once.begin() }
            // Each dictation is tried three times (stream, fallback, a stray repeat), in any order.
            let tries = (dictations + dictations + dictations).shuffled(using: &generator)
            var pasted: [Int: Int] = [:]
            for dictation in tries where once.claim(dictation) { pasted[dictation, default: 0] += 1 }
            #expect(pasted == Dictionary(uniqueKeysWithValues: dictations.map { ($0, 1) }))
        }
    }

    // R2: only one copy of the app listens to the keyboard.
    @Test func aloneItRuns() {
        #expect(OneCopy.decide(me: .init(pid: 10, installed: false), others: []) == .run)
        // Itself in the list doesn't count.
        #expect(OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 10, installed: true)]) == .run)
    }

    @Test func theInstalledCopyQuitsACopyFromTheDiskImage() {
        let decision = OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 7, installed: false)])
        #expect(decision == .quitOthers([7]))
    }

    @Test func aCopyFromTheDiskImageGivesWayToTheInstalledOne() {
        let decision = OneCopy.decide(me: .init(pid: 10, installed: false), others: [.init(pid: 7, installed: true)])
        #expect(decision == .quitSelf(activate: 7))
    }

    @Test func betweenEqualsTheOneAlreadyRunningStays() {
        #expect(
            OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 7, installed: true)])
                == .quitSelf(activate: 7)
        )
        #expect(
            OneCopy.decide(me: .init(pid: 10, installed: false), others: [.init(pid: 7, installed: false)])
                == .quitSelf(activate: 7)
        )
    }

    @Test func aNewerInstalledBuildReplacesAnOldInstalledCopy() {
        // An old Hearth.app still running at login, and the new Hotsauce.app opened next to it.
        #expect(
            OneCopy.decide(me: .init(pid: 10, installed: true, build: 200), others: [.init(pid: 7, installed: true, build: 120)])
                == .quitOthers([7])
        )
        #expect(
            OneCopy.decide(me: .init(pid: 10, installed: true, build: 120), others: [.init(pid: 7, installed: true, build: 200)])
                == .quitSelf(activate: 7)
        )
    }

    @Test func installedBeatsANewerBuildFromTheDiskImage() {
        #expect(
            OneCopy.decide(me: .init(pid: 10, installed: false, build: 300), others: [.init(pid: 7, installed: true, build: 200)])
                == .quitSelf(activate: 7)
        )
    }

    @Test func anInstalledCopyIsBroughtForwardBeforeAnyOther() {
        let decision = OneCopy.decide(
            me: .init(pid: 10, installed: false),
            others: [.init(pid: 7, installed: false), .init(pid: 8, installed: true)]
        )
        #expect(decision == .quitSelf(activate: 8))
    }
}
