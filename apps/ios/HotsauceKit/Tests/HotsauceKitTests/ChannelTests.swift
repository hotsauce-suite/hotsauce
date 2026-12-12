import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I6.
@Suite struct ChannelTests {
    let channel = Channel(defaults: UserDefaults(suiteName: "channel-\(UUID())")!)
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func theMicKeyOpensTheAppUntilItIsListening() {
        #expect(!channel.appIsListening(now: now))
        channel.publish(Channel.State(phase: .ready, heartbeat: now))
        #expect(channel.appIsListening(now: now.addingTimeInterval(1)))
        // The app was stopped or suspended: its heartbeat goes stale.
        #expect(!channel.appIsListening(now: now.addingTimeInterval(Channel.staleAfter + 0.1)))
        channel.publish(Channel.State(phase: .off, heartbeat: now))
        #expect(!channel.appIsListening(now: now))
    }

    @Test func theAppActsOnEachCommandOnce() {
        let id = channel.send(.start, now: now)
        let first = channel.command(after: nil, now: now)
        #expect(first == Channel.Command(id: id, action: .start, at: now))
        #expect(channel.command(after: first, now: now) == nil)
        channel.send(.stop, id: id, now: now.addingTimeInterval(2))
        #expect(channel.command(after: first, now: now.addingTimeInterval(2))?.action == .stop)
    }

    @Test func anOldStartIsIgnored() {
        channel.send(.start, now: now)
        #expect(channel.command(after: nil, now: now.addingTimeInterval(11)) == nil)
    }

    @Test func aResultReachesTheKeyboardOnceAndOnlyForItsDictation() {
        let id = channel.send(.start, now: now)
        channel.publish(Channel.State(phase: .ready, heartbeat: now, outcome: Channel.Outcome(id: "another", text: "Not mine")))
        #expect(channel.takeOutcome(for: id) == nil)
        channel.publish(Channel.State(phase: .ready, heartbeat: now, outcome: Channel.Outcome(id: id, text: "Hello there.")))
        #expect(channel.takeOutcome(for: id)?.text == "Hello there.")
        #expect(channel.takeOutcome(for: id) == nil)
    }

    @Test func stateSurvivesTheRoundTrip() {
        let state = Channel.State(phase: .recording, level: 0.4, heartbeat: now, outcome: Channel.Outcome(id: "x", error: "Try again."), connected: true, choice: .literal)
        channel.publish(state)
        #expect(channel.state() == state)
    }
}
