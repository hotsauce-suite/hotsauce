import XCTest
@testable import DictateCore

/// docs/PLAN-dictate-paste-once.md
final class PasteOnceTests: XCTestCase {
    // R1: a finished dictation can't paste twice.
    func testAFinishedDictationPastesOnlyOnce() {
        var once = PasteOnce()
        let dictation = once.begin()
        XCTAssertTrue(once.claim(dictation))
        XCTAssertFalse(once.claim(dictation), "a second paste of the same dictation is refused")
        XCTAssertFalse(once.claim(dictation))
    }

    func testEachNewDictationPastesOnce() {
        var once = PasteOnce()
        let first = once.begin()
        let second = once.begin()
        XCTAssertNotEqual(first, second)
        XCTAssertTrue(once.claim(second))
        // The earlier one can still land (it was slower), once.
        XCTAssertTrue(once.claim(first))
        XCTAssertFalse(once.claim(first))
        XCTAssertFalse(once.claim(second))
    }

    func testANumberThatWasNeverHandedOutNeverPastes() {
        var once = PasteOnce()
        XCTAssertFalse(once.claim(0))
        XCTAssertFalse(once.claim(1))
        _ = once.begin()
        XCTAssertFalse(once.claim(2))
    }

    func testOldDictationsStayRefusedAfterManyMore() {
        var once = PasteOnce()
        let first = once.begin()
        XCTAssertTrue(once.claim(first))
        for _ in 0..<200 {
            XCTAssertTrue(once.claim(once.begin()))
        }
        XCTAssertFalse(once.claim(first))
    }

    func testEveryDictationPastesExactlyOnceHoweverTheTriesInterleave() {
        var generator = SystemRandomNumberGenerator()
        for _ in 0..<50 {
            var once = PasteOnce()
            let dictations = (0..<10).map { _ in once.begin() }
            // Each dictation is tried three times (stream, fallback, a stray repeat), in any order.
            let tries = (dictations + dictations + dictations).shuffled(using: &generator)
            var pasted: [Int: Int] = [:]
            for dictation in tries where once.claim(dictation) { pasted[dictation, default: 0] += 1 }
            XCTAssertEqual(pasted, Dictionary(uniqueKeysWithValues: dictations.map { ($0, 1) }))
        }
    }

    // R2: only one copy of the app listens to the keyboard.
    func testAloneItRuns() {
        XCTAssertEqual(OneCopy.decide(me: .init(pid: 10, installed: false), others: []), .run)
        // Itself in the list doesn't count.
        XCTAssertEqual(OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 10, installed: true)]), .run)
    }

    func testTheInstalledCopyQuitsACopyFromTheDiskImage() {
        let decision = OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 7, installed: false)])
        XCTAssertEqual(decision, .quitOthers([7]))
    }

    func testACopyFromTheDiskImageGivesWayToTheInstalledOne() {
        let decision = OneCopy.decide(me: .init(pid: 10, installed: false), others: [.init(pid: 7, installed: true)])
        XCTAssertEqual(decision, .quitSelf(activate: 7))
    }

    func testBetweenEqualsTheOneAlreadyRunningStays() {
        XCTAssertEqual(
            OneCopy.decide(me: .init(pid: 10, installed: true), others: [.init(pid: 7, installed: true)]),
            .quitSelf(activate: 7)
        )
        XCTAssertEqual(
            OneCopy.decide(me: .init(pid: 10, installed: false), others: [.init(pid: 7, installed: false)]),
            .quitSelf(activate: 7)
        )
    }

    func testANewerInstalledBuildReplacesAnOldInstalledCopy() {
        // An old Hearth.app still running at login, and the new Hotsauce.app opened next to it.
        XCTAssertEqual(
            OneCopy.decide(me: .init(pid: 10, installed: true, build: 200), others: [.init(pid: 7, installed: true, build: 120)]),
            .quitOthers([7])
        )
        XCTAssertEqual(
            OneCopy.decide(me: .init(pid: 10, installed: true, build: 120), others: [.init(pid: 7, installed: true, build: 200)]),
            .quitSelf(activate: 7)
        )
    }

    func testInstalledBeatsANewerBuildFromTheDiskImage() {
        XCTAssertEqual(
            OneCopy.decide(me: .init(pid: 10, installed: false, build: 300), others: [.init(pid: 7, installed: true, build: 200)]),
            .quitSelf(activate: 7)
        )
    }

    func testAnInstalledCopyIsBroughtForwardBeforeAnyOther() {
        let decision = OneCopy.decide(
            me: .init(pid: 10, installed: false),
            others: [.init(pid: 7, installed: false), .init(pid: 8, installed: true)]
        )
        XCTAssertEqual(decision, .quitSelf(activate: 8))
    }
}
