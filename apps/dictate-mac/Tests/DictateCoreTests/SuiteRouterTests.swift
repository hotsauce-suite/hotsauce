import Foundation
import Testing
@testable import DictateCore

@Suite struct SuiteRouterTests {
    let router = SuiteRouter(server: URL(string: "https://office.example.com")!)

    func url(_ s: String) -> URL { URL(string: s)! }

    @Test func suitePagesStayInTheWindow() {
        #expect(router.decide(url("https://office.example.com/meetings"), isMainFrame: true, userClicked: true, newWindow: false) == .allow)
        #expect(router.decide(url("https://OFFICE.example.com:443/docs"), isMainFrame: true, userClicked: true, newWindow: false) == .allow)
    }

    @Test func otherOriginsOfTheSameHostAreNotTheSuite() {
        #expect(!router.isSuite(url("http://office.example.com/")))
        #expect(!router.isSuite(url("https://office.example.com:8443/")))
        #expect(!router.isSuite(url("https://chat.office.example.com/")))
        #expect(!router.isSuite(url("https://office.example.com.evil.com/")))
    }

    @Test func clickedLinksElsewhereOpenInTheBrowser() {
        #expect(router.decide(url("https://github.com/x"), isMainFrame: true, userClicked: true, newWindow: false) == .openExternally)
        #expect(router.decide(url("https://chat.office.example.com"), isMainFrame: true, userClicked: true, newWindow: false) == .openExternally)
    }

    @Test func newWindowsOpenElsewhereUnlessTheyAreTheSuite() {
        #expect(router.decide(url("https://chat.office.example.com"), isMainFrame: true, userClicked: true, newWindow: true) == .openExternally)
        #expect(router.decide(url("https://office.example.com/clips/abc"), isMainFrame: true, userClicked: true, newWindow: true) == .loadInWindow(url("https://office.example.com/clips/abc")))
    }

    @Test func signInGoesThroughTheBrowser() {
        for page in ["https://accounts.google.com/o/oauth2/v2/auth?x=1", "https://clerk.office.example.com/v1/oauth_callback",
                     "https://accounts.office.example.com/sign-in", "https://smart-fox-1.clerk.accounts.dev/v1/client"] {
            #expect(router.decide(url(page), isMainFrame: true, userClicked: true, newWindow: false) == .signInWithBrowser, Comment(rawValue: page))
            #expect(router.decide(url(page), isMainFrame: true, userClicked: false, newWindow: true) == .signInWithBrowser, Comment(rawValue: page))
        }
        #expect(!router.isSignIn(url("http://accounts.google.com/")))
        #expect(!router.isSignIn(url("https://accounts.google.com.evil.com/")))
        #expect(!router.isSignIn(url("https://evilclerk.com/")))
    }

    @Test func googleConsentOpensInBrowser() {
        let driveConsent = url("https://accounts.google.com/o/oauth2/v2/auth?client_id=1&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.readonly")
        #expect(router.isGoogleConsent(driveConsent))
        #expect(router.decide(driveConsent, isMainFrame: true, userClicked: true, newWindow: false) == .openExternally)
        #expect(router.decide(driveConsent, isMainFrame: true, userClicked: true, newWindow: true) == .openExternally)
        let contactsConsent = url("https://accounts.google.com/o/oauth2/v2/auth?client_id=1&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcontacts.readonly")
        #expect(router.isGoogleConsent(contactsConsent))
        #expect(router.decide(contactsConsent, isMainFrame: true, userClicked: true, newWindow: true) == .openExternally)
        let plainSignIn = url("https://accounts.google.com/o/oauth2/v2/auth?client_id=1&scope=openid%20email")
        #expect(!router.isGoogleConsent(plainSignIn))
        #expect(router.decide(plainSignIn, isMainFrame: true, userClicked: true, newWindow: false) == .signInWithBrowser)
    }

    @Test func otherSitesNeverLoadInTheWindow() {
        // A script or redirect elsewhere goes to the browser, which shows the address.
        #expect(router.decide(url("https://evil.example/fake-login"), isMainFrame: true, userClicked: false, newWindow: false) == .openExternally)
        #expect(router.decide(url("https://accounts.youtube.com/x"), isMainFrame: true, userClicked: false, newWindow: false) == .openExternally)
        // Iframes load where they are.
        #expect(router.decide(url("https://www.youtube.com/embed/x"), isMainFrame: false, userClicked: false, newWindow: false) == .allow)
    }

    @Test func noPageCanOpenOtherAppsOrFiles() {
        for target in ["file:///Users/me/Downloads/x.command", "file:///System/Applications/Calculator.app", "ssh://host",
                       "x-apple.systempreferences:com.apple.x", "zoommtg://x", "javascript:alert(1)"] {
            for clicked in [true, false] {
                #expect(router.decide(url(target), isMainFrame: true, userClicked: clicked, newWindow: false) == .cancel, Comment(rawValue: target))
                #expect(router.decide(url(target), isMainFrame: false, userClicked: clicked, newWindow: true) == .cancel, Comment(rawValue: target))
            }
        }
    }

    @Test func mailLinksOpenOnAClick() {
        #expect(router.decide(url("mailto:a@b.com"), isMainFrame: true, userClicked: true, newWindow: false) == .openExternally)
        #expect(router.decide(url("mailto:a@b.com"), isMainFrame: true, userClicked: false, newWindow: false) == .cancel)
        #expect(router.decide(url("blob:https://office.example.com/1"), isMainFrame: true, userClicked: true, newWindow: false) == .allow)
        #expect(router.decide(url("about:blank"), isMainFrame: false, userClicked: false, newWindow: false) == .allow)
    }

    @Test func theAppsOwnLinksComeBackToIt() {
        let connect = url("hearth-dictate://connect?token=x")
        #expect(router.decide(connect, isMainFrame: true, userClicked: false, newWindow: false) == .handleInApp(connect))
        let deep = url("hearth://meetings")
        #expect(router.decide(deep, isMainFrame: true, userClicked: true, newWindow: true) == .handleInApp(deep))
    }

    @Test func pathsBecomeSuiteURLs() {
        #expect(router.url(forPath: "/meetings/start?event=a%20b#x")?.absoluteString == "https://office.example.com/meetings/start?event=a%20b#x")
        #expect(SuiteRouter(server: url("http://localhost:3000")).url(forPath: "/docs")?.absoluteString == "http://localhost:3000/docs")
        for bad in ["meetings", "//evil.com/x", "https://evil.com/x", "/\\evil.com", "", "/api/calendar/upcoming", "/API/x", "/api?x", "/mcp", "/ws/dictation", "/desktop/finish#ticket=x", "/Desktop%2Ffinish"] {
            #expect(router.url(forPath: bad) == nil, Comment(rawValue: bad))
        }
    }

    @Test func deepLinks() {
        #expect(SuiteRouter.deepLinkPath(url("hearth://meetings/start?event=1")) == "/meetings/start?event=1")
        #expect(SuiteRouter.deepLinkPath(url("hearth:///docs/team/a.md#L3")) == "/docs/team/a.md#L3")
        #expect(SuiteRouter.deepLinkPath(url("hearth://")) == "/")
        #expect(SuiteRouter.deepLinkPath(url("HEARTH://clips")) == "/clips")
        #expect(SuiteRouter.deepLinkPath(url("hearth-dictate://open?path=/meetings")) == "/meetings")
        #expect(SuiteRouter.deepLinkPath(url("hearth-dictate://open?path=//evil.com")) == nil)
        #expect(SuiteRouter.deepLinkPath(url("hearth-dictate://connect?token=x")) == nil)
        #expect(SuiteRouter.deepLinkPath(url("https://office.example.com/docs")) == nil)
        #expect(SuiteRouter.deepLinkPath(url("hotsauce://docs"), scheme: "hotsauce") == "/docs")
        // Whatever the link says, the result only ever becomes a path on the configured server.
        #expect(router.url(forPath: SuiteRouter.deepLinkPath(url("hearth:////evil.com/x"))!)?.host == "office.example.com")
    }
}

@Suite struct DownloadNameTests {
    let folder = URL(fileURLWithPath: "/Users/me/Downloads")

    @Test func unusedNameIsKept() {
        #expect(DownloadName.unique("clip.mp4", in: folder) { _ in false }.lastPathComponent == "clip.mp4")
    }

    @Test func takenNamesGetANumber() {
        let taken: Set<String> = ["clip.mp4", "clip 2.mp4", "notes"]
        let exists: (URL) -> Bool = { taken.contains($0.lastPathComponent) }
        #expect(DownloadName.unique("clip.mp4", in: folder, exists: exists).lastPathComponent == "clip 3.mp4")
        #expect(DownloadName.unique("notes", in: folder, exists: exists).lastPathComponent == "notes 2")
    }

    @Test func namesCantLeaveTheFolder() {
        let result = DownloadName.unique("../../etc/passwd", in: folder) { _ in false }
        #expect(result.deletingLastPathComponent().path == folder.path)
        #expect(result.lastPathComponent == "passwd")
        #expect(DownloadName.unique("  ", in: folder) { _ in false }.lastPathComponent == "download")
        #expect(DownloadName.unique("..", in: folder) { _ in false }.lastPathComponent == "download")
    }
}

@Suite struct MeetingReminderTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func meeting(_ id: String, in seconds: TimeInterval, attendees: Int = 2, link: String? = nil) -> UpcomingMeeting {
        UpcomingMeeting(id: id, title: id, start: now.addingTimeInterval(seconds),
                        attendees: (0 ..< attendees).map { _ in .init(email: "a@b.com") }, meetLink: link)
    }

    @Test func decodesTheServersList() throws {
        let json = #"[{"id":"e1","title":"Acme sync","start":"2026-11-11T19:00:00.000Z","end":"2026-11-11T19:30:00.000Z","attendees":[{"email":"a@x.com","name":"A"}],"meetLink":"https://meet.google.com/x"},{"id":"e2","title":"Solo","start":"2026-11-11T20:00:00Z","end":"2026-11-11T20:30:00Z","attendees":[]}]"#
        let list = try UpcomingMeeting.decodeList(Data(json.utf8))
        #expect(list.map(\.id) == ["e1", "e2"])
        #expect(list[0].start == ISO8601DateFormatter().date(from: "2026-11-11T19:00:00Z"))
        #expect(list[0].end == ISO8601DateFormatter().date(from: "2026-11-11T19:30:00Z"))
        #expect(list[1].attendees.count == 0)
        #expect(list[0].joinURL == URL(string: "https://meet.google.com/x"))
        #expect(list[1].meetLink == nil)
    }

    @Test func remindsAMeetingWithACallLinkEvenWithNobodyInvited() {
        var planner = ReminderPlanner()
        let due = planner.due([meeting("call", in: 60, attendees: 0, link: "https://zoom.us/j/1"),
                               meeting("app", in: 60, attendees: 0, link: "zoommtg://zoom.us/join?confno=1"),
                               meeting("focus", in: 60, attendees: 0),
                               meeting("blank", in: 60, attendees: 0, link: " \n")], now: now)
        #expect(due.map(\.id) == ["call", "app"])
    }

    @Test func joinsOnlyWebLinks() {
        #expect(meeting("m", in: 0, link: " https://teams.microsoft.com/l/x ").joinURL?.host == "teams.microsoft.com")
        #expect(meeting("m", in: 0, link: "file:///etc/passwd").joinURL == nil)
        #expect(meeting("m", in: 0, link: "javascript:alert(1)").joinURL == nil)
        #expect(meeting("m", in: 0, link: "not a link").joinURL == nil)
        #expect(meeting("m", in: 0).joinURL == nil)
        #expect(meeting("m", in: 0, link: "https://meet.google.com/x\n").joinURL?.host == "meet.google.com")
        // An app link is reminded but not opened: the notice offers only "Just take notes".
        #expect(meeting("m", in: 0, link: "zoommtg://zoom.us/join").joinURL == nil)
    }

    @Test func remindsMeetingsWithAttendeesStartingWithinTheLead() {
        var planner = ReminderPlanner()
        let due = planner.due([meeting("soon", in: 60), meeting("solo", in: 60, attendees: 0),
                               meeting("later", in: 200), meeting("started", in: -10)], now: now)
        #expect(due.map(\.id) == ["soon"])
    }

    @Test func remindsOncePerEventAndStart() {
        var planner = ReminderPlanner()
        #expect(planner.due([meeting("m", in: 80)], now: now).count == 1)
        #expect(planner.due([meeting("m", in: 80)], now: now.addingTimeInterval(1)).count == 0)
        // Moved to a new time: reminded again then.
        let moved = meeting("m", in: 600)
        #expect(planner.due([moved], now: now.addingTimeInterval(530)).count == 1)
    }

    @Test func forgetsOldMeetings() {
        var planner = ReminderPlanner()
        _ = planner.due([meeting("m", in: 60)], now: now)
        _ = planner.due([], now: now.addingTimeInterval(2 * 3_600))
        #expect(planner.sent.isEmpty)
    }

    @Test func matchesACallToTheMeetingItWasRemindedFor() {
        var planner = ReminderPlanner()
        let standup = UpcomingMeeting(id: "standup", title: "Standup", start: now.addingTimeInterval(60),
                                      end: now.addingTimeInterval(16 * 60), attendees: [.init(email: "a@b.com")])
        let review = UpcomingMeeting(id: "review", title: "Review", start: now.addingTimeInterval(60),
                                     attendees: [.init(email: "a@b.com")])
        // Nothing reminded yet: a call is just a call.
        #expect(planner.remindedMeeting(at: now) == nil)
        _ = planner.due([standup], now: now)
        #expect(planner.remindedMeeting(at: now)?.id == "standup")                       // joined early
        #expect(planner.remindedMeeting(at: now.addingTimeInterval(10 * 60))?.id == "standup")
        #expect(planner.remindedMeeting(at: now.addingTimeInterval(17 * 60)) == nil)     // after its end
        #expect(planner.remindedMeeting(at: now.addingTimeInterval(-5 * 60)) == nil)     // too early
        // No end on the invite: half an hour.
        var other = ReminderPlanner()
        _ = other.due([review], now: now)
        #expect(other.remindedMeeting(at: now.addingTimeInterval(30 * 60))?.id == "review")
        #expect(other.remindedMeeting(at: now.addingTimeInterval(32 * 60)) == nil)
    }

    // docs/PLAN-right-meeting.md
    private func twoAtOnce() -> (planner: ReminderPlanner, client: UpcomingMeeting, standup: UpcomingMeeting) {
        let client = UpcomingMeeting(id: "client", title: "Acme <> Bolt", start: now.addingTimeInterval(60),
                                     end: now.addingTimeInterval(31 * 60), attendees: [.init(email: "a@b.com")],
                                     meetLink: "https://meet.google.com/abc-defg-hij")
        let standup = UpcomingMeeting(id: "standup", title: "Daily standup", start: now.addingTimeInterval(60),
                                      end: now.addingTimeInterval(16 * 60), attendees: [.init(email: "a@b.com")],
                                      meetLink: "https://meet.google.com/xyz-uvwx-rst")
        var planner = ReminderPlanner()
        _ = planner.due([standup, client], now: now)
        return (planner, client, standup)
    }

    @Test func asksWhichWhenTwoMeetingsStartTogether() {
        let (planner, client, standup) = twoAtOnce()
        #expect(planner.match(at: now) == .choose([client, standup]))
        // A window that names neither, or a tab that isn't a call, settles nothing.
        #expect(planner.match(at: now, windowTitles: ["Meet - new-code-now", "Daily standup - Google Calendar"])
            == .choose([client, standup]))
        // The standup is over: only the longer one can still be on.
        #expect(planner.match(at: now.addingTimeInterval(20 * 60)) == .one(client))
    }

    @Test func theCallWindowSaysWhichMeetingItIs() {
        let (planner, client, standup) = twoAtOnce()
        #expect(planner.match(at: now, windowTitles: ["Inbox", "Meet - abc-defg-hij 🔊"]) == .one(client))
        #expect(planner.match(at: now, windowTitles: ["Meet - Daily standup"]) == .one(standup))
        #expect(planner.match(at: now, windowTitles: ["Meet - abc-defg-hij", "Meet - xyz-uvwx-rst"])
            == .choose([client, standup]))
    }

    @Test func aWindowNamesAMeetingOnlyByItsWholeName() {
        #expect(!meeting("Meeting", in: 0).isNamed(inCallWindow: "Zoom Meeting"))
        #expect(!meeting("Sync", in: 0).isNamed(inCallWindow: "Meet - Design sync"))
        #expect(!meeting("Sync", in: 0).isNamed(inCallWindow: "Meet - Async planning"))
        #expect(meeting("Design sync", in: 0).isNamed(inCallWindow: "Meet - Design sync 🔊 - Google Chrome"))
        #expect(meeting("Board <> Acme", in: 0).isNamed(inCallWindow: "Board <> Acme | Microsoft Teams"))
    }

    @Test func aTabLeftOpenFromTheLastCallDoesNotDecide() {
        let (planner, client, _) = twoAtOnce()
        var later = planner
        let next = meeting("next", in: 30 * 60)
        _ = later.due([next], now: now.addingTimeInterval(29 * 60))
        #expect(later.match(at: now.addingTimeInterval(29 * 60), windowTitles: ["Meet - abc-defg-hij"])
            == .choose([next, client]))
    }

    @Test func aMinuteApartStillCountsAsTogether() {
        var planner = ReminderPlanner()
        let first = meeting("first", in: 60)
        let second = meeting("second", in: 120)
        _ = planner.due([first], now: now)
        _ = planner.due([second], now: now.addingTimeInterval(30))
        #expect(planner.match(at: now.addingTimeInterval(60)) == .choose([first, second]))
    }

    @Test func theMeetingAcceptedOnTheReminderWins() {
        var (planner, client, standup) = twoAtOnce()
        planner.markAccepted(client, at: now)
        #expect(planner.match(at: now.addingTimeInterval(10)) == .one(client))
        #expect(planner.match(at: now.addingTimeInterval(120)) == .choose([client, standup]))
    }

    @Test func aLoneOrNearerMeetingNeedsNoQuestion() {
        var planner = ReminderPlanner()
        #expect(planner.match(at: now) == .none)
        let first = meeting("first", in: 60)
        let second = meeting("second", in: 600)
        _ = planner.due([first], now: now)
        #expect(planner.match(at: now) == .one(first))
        _ = planner.due([second], now: now.addingTimeInterval(530))
        #expect(planner.match(at: now.addingTimeInterval(560)) == .one(second))
    }

    @Test func aChoiceSaysHowToJoin() {
        #expect(meeting("m", in: 0, link: "https://zoom.us/j/1").choiceDetail == "Zoom")
        #expect(meeting("m", in: 0, link: "https://call.example.com/1").choiceDetail == "Call link")
        #expect(meeting("m", in: 0, link: "zoommtg://zoom.us/join").choiceDetail == "Call link")
        #expect(meeting("m", in: 0).choiceDetail == "No call link")
    }

    @Test func callStartPathNamesTheEventAndTheApp() {
        #expect(meeting("a&b", in: 0).callStartPath(app: "Microsoft Teams")
            == "/meetings/start?event=a%26b&via=mac-call&app=Microsoft%20Teams")
    }

    @Test func prepPathNamesTheEventAndItsStart() {
        let m = UpcomingMeeting(id: "a&b", title: "T", start: Date(timeIntervalSince1970: 1_800_000_000), attendees: [])
        #expect(m.prepAPIPath == "/api/calendar/prep?event=a%26b&at=2027-01-15T08%3A00%3A00Z")
    }

    @Test func prepLineIsReadStrictly() {
        func line(_ json: String) -> String? { UpcomingMeeting.prepLine(from: Data(json.utf8)) }
        #expect(line(#"{"line":"Last time: Run a pilot · 2 open tasks","meetings":[]}"#) == "Last time: Run a pilot · 2 open tasks")
        #expect(line(#"{"line":"  two\nlines  "}"#) == "two lines")
        #expect(line(#"{"line":""}"#) == nil)
        #expect(line(#"{"line":3}"#) == nil)
        #expect(line("not json") == nil)
        #expect(line(#"{"line":"\#(String(repeating: "a", count: 300))"}"#)?.count == 200)
    }

    @Test func reminderBodyAddsThePrepLine() {
        let withLink = UpcomingMeeting(id: "x", title: "T", start: now, attendees: [], meetLink: "https://meet.google.com/abc")
        let plain = UpcomingMeeting(id: "y", title: "T", start: now, attendees: [.init(email: "a@b.com")])
        #expect(withLink.reminderBody(prep: nil) == "It starts in about a minute. Click to join the call and take notes.")
        #expect(plain.reminderBody(prep: "") == "It starts in about a minute. Click to take notes.")
        #expect(plain.reminderBody(prep: "First meeting with them") == "It starts in about a minute. Click to take notes.\nFirst meeting with them")
    }

    @Test func startPathEncodesTheId() {
        #expect(meeting("abc_123", in: 0).pagePath == "/meetings/start?event=abc_123")
        #expect(meeting("abc_123", in: 0).startPath == "/meetings/start?event=abc_123&via=mac-reminder")
        #expect(meeting("a&b=c#d/e", in: 0).startPath == "/meetings/start?event=a%26b%3Dc%23d%2Fe&via=mac-reminder")
    }

    @Test func displayTitleFallsBackWhenBlank() {
        #expect(UpcomingMeeting(id: "1", title: "  Standup  ", start: now, attendees: []).displayTitle == "Standup")
        #expect(UpcomingMeeting(id: "2", title: "   \n ", start: now, attendees: []).displayTitle == "Upcoming meeting")
    }

    @Test func callServiceNameMatchesKnownHostsStrictly() {
        func service(_ link: String?) -> String? {
            UpcomingMeeting(id: "1", title: "T", start: now, attendees: [], meetLink: link).callServiceName
        }
        #expect(service("https://meet.google.com/abc-defg-hij") == "Google Meet")
        #expect(service("https://us05web.zoom.us/j/123456") == "Zoom")
        #expect(service("https://zoom.us/j/123456") == "Zoom")
        #expect(service("https://teams.microsoft.com/l/meetup-join/1") == "Microsoft Teams")
        #expect(service("https://teams.live.com/meet/123") == "Microsoft Teams")
        #expect(service("https://acme.webex.com/meet/alex") == "Webex")
        #expect(service("https://whereby.com/room") == "Whereby")
        #expect(service("https://evil-zoom.us/j/1") == nil)
        #expect(service("https://meet.google.com.evil.example/abc") == nil)
        #expect(service("zoommtg://zoom.us/join?confno=1") == nil)
        #expect(service(nil) == nil)
    }

    @Test func reminderSubtitleIncludesKnownService() {
        let meet = UpcomingMeeting(id: "1", title: "T", start: now, attendees: [], meetLink: "https://meet.google.com/abc")
        let custom = UpcomingMeeting(id: "2", title: "T", start: now, attendees: [], meetLink: "https://call.example.com/1")
        let none = UpcomingMeeting(id: "3", title: "T", start: now, attendees: [.init(email: "a@b.com")])
        #expect(meet.reminderSubtitle == "Starts in 1 min · Google Meet")
        #expect(custom.reminderSubtitle == "Starts in 1 min")
        #expect(none.reminderSubtitle == "Starts in 1 min")
    }

    @Test func acceptedMeetingSuppressesImmediateCallOffer() {
        var planner = ReminderPlanner()
        let standup = meeting("standup", in: 60)
        _ = planner.due([standup], now: now)
        #expect(!planner.wasRecentlyAccepted(standup, at: now))
        planner.markAccepted(standup, at: now)
        #expect(planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(30)))
        #expect(planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(89)))
        #expect(!planner.wasRecentlyAccepted(standup, at: now.addingTimeInterval(91)))
        // A different meeting is unaffected.
        #expect(!planner.wasRecentlyAccepted(meeting("other", in: 60), at: now.addingTimeInterval(10)))
    }

    @Test func offerTagMatchingOnlyHidesMatchingOrUnconditional() {
        #expect(OfferTag.shouldHide(current: "meeting abc", requested: "meeting abc"))
        #expect(!OfferTag.shouldHide(current: "meeting abc", requested: "call"))
        #expect(!OfferTag.shouldHide(current: "call", requested: "meeting abc"))
        #expect(OfferTag.shouldHide(current: "meeting abc", requested: nil))
        #expect(!OfferTag.shouldHide(current: nil, requested: "call"))
    }

    @Test func disabledRemindersReturnNothingWithoutMarkingSent() {
        var planner = ReminderPlanner()
        let standup = meeting("standup", in: 60)
        #expect(planner.due([standup], enabled: false, now: now).isEmpty)
        // Turning reminders back on still delivers the meeting because it wasn't marked sent.
        #expect(planner.due([standup], enabled: true, now: now).map(\.id) == ["standup"])
    }

    @Test func withdrawnMeetingPreventsStalePendingReminder() {
        var planner = ReminderPlanner()
        let standup = meeting("standup", in: 60)
        _ = planner.due([standup], now: now)
        #expect(!planner.wasWithdrawn(standup))
        planner.markWithdrawn(standup)
        #expect(planner.wasWithdrawn(standup))
        #expect(!planner.wasWithdrawn(meeting("other", in: 60)))
    }
}
