import XCTest
@testable import DictateCore

final class BoundedAskTests: XCTestCase {
    func testAnswersWhenTheQueueIsFree() {
        let queue = DispatchQueue(label: "test.free")
        XCTAssertTrue(BoundedAsk.ask(on: queue, within: 1) { true })
        XCTAssertFalse(BoundedAsk.ask(on: queue, within: 1) { false })
    }

    func testBusyQueueGivesFalseAndTheQuestionNeverRuns() {
        let queue = DispatchQueue(label: "test.busy")
        let release = DispatchSemaphore(value: 0)
        queue.async { release.wait() } // the "main thread" is stuck
        let ran = expectation(description: "question ran")
        ran.isInverted = true
        let began = Date()
        let answer = BoundedAsk.ask(on: queue, within: 0.05) {
            ran.fulfill()
            return true
        }
        XCTAssertFalse(answer)
        XCTAssertLessThan(Date().timeIntervalSince(began), 0.5)
        release.signal()
        wait(for: [ran], timeout: 0.3)
    }

    func testQuestionsRunInOrderAfterEarlierWork() {
        let queue = DispatchQueue(label: "test.order")
        var log: [String] = []
        queue.async { log.append("key down") }
        let answer = BoundedAsk.ask(on: queue, within: 1) {
            log.append("escape")
            return log == ["key down", "escape"]
        }
        XCTAssertTrue(answer)
    }
}
