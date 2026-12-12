import Foundation
import Testing
@testable import HotsauceKit

// PLAN-iphone-dictation I2.
@Suite struct ConnectCallbackTests {
    let state = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
    let key = "hdt_" + String(repeating: "k", count: 43)

    @Test func takesTheKeyForTheStateItSent() {
        let url = URL(string: "hotsauce://connect?state=\(state)&token=\(key)")!
        #expect(ConnectCallback.parse(url, expecting: state) == .connected(token: key))
    }

    @Test func takesNotNow() {
        let url = URL(string: "hotsauce://connect?state=\(state)&declined=1")!
        #expect(ConnectCallback.parse(url, expecting: state) == .declined)
    }

    @Test func refusesAnotherState() {
        let url = URL(string: "hotsauce://connect?state=someone-elses-state-0123456789abcdef&token=\(key)")!
        #expect(ConnectCallback.parse(url, expecting: state) == nil)
        #expect(ConnectCallback.parse(URL(string: "hotsauce://connect?token=\(key)")!, expecting: state) == nil)
        #expect(ConnectCallback.parse(URL(string: "hotsauce://connect?state=&token=\(key)")!, expecting: "") == nil)
    }

    @Test(arguments: ["hpt_" + String(repeating: "k", count: 43), "hdt_short", "hdt_" + String(repeating: "k", count: 30) + "%20x", ""])
    func refusesAnythingButADictateKey(_ token: String) {
        let url = URL(string: "hotsauce://connect?state=\(state)&token=\(token)")!
        #expect(ConnectCallback.parse(url, expecting: state) == nil)
    }

    @Test func refusesOtherLinks() {
        #expect(ConnectCallback.parse(URL(string: "https://connect?state=\(state)&token=\(key)")!, expecting: state) == nil)
        #expect(ConnectCallback.parse(URL(string: "hotsauce://dictate?state=\(state)&token=\(key)")!, expecting: state) == nil)
    }

    @Test func makesFreshStatesThePageAccepts() {
        let a = ConnectCallback.newState()
        let b = ConnectCallback.newState()
        #expect(a != b)
        // The page's isPhoneState: 32 to 128 of A-Z a-z 0-9 _ -.
        #expect(a.range(of: #"^[A-Za-z0-9_-]{32,128}$"#, options: .regularExpression) != nil)
    }
}
