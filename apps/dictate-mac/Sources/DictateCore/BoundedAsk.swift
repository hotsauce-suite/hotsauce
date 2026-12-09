import Foundation

/// A question put to another queue (the main thread) from the key tap's own thread, waited for
/// only so long (docs/PLAN-fast-shortcut.md, R3). The tap must answer macOS at once whether to
/// swallow a key; when the main thread is busy past `within`, the key goes through unswallowed and
/// the question is dropped unasked, so nothing acts on a key the front app also got.
public enum BoundedAsk {
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var answer = false
        var done = false
        var abandoned = false
    }

    /// Runs `question` on `queue` and returns its answer, or false when it didn't run in time.
    /// Must not be called on `queue` itself.
    public static func ask(on queue: DispatchQueue, within seconds: TimeInterval, _ question: @escaping () -> Bool) -> Bool {
        let box = Box()
        let answered = DispatchSemaphore(value: 0)
        queue.async {
            box.lock.lock()
            defer { box.lock.unlock() }
            guard !box.abandoned else { return }
            box.answer = question()
            box.done = true
            answered.signal()
        }
        if answered.wait(timeout: .now() + seconds) == .success { return box.answer }
        box.lock.lock()
        defer { box.lock.unlock() }
        // It may have finished between the timeout and taking the lock.
        if box.done { return box.answer }
        box.abandoned = true
        return false
    }
}
