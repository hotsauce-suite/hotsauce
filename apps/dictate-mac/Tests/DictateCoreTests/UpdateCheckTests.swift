import DictateCore
import Foundation
import Testing

/// docs/PLAN-mac-check-for-updates.md C2-C4.
struct UpdateCheckTests {
    @Test func saysWhichVersionIsUpToDate() {
        let message = UpdateCheck.message(.upToDate(version: "0.62.4", build: "140"), name: "Hotsauce")
        #expect(message.title == "You’re up to date")
        #expect(message.text == "Hotsauce 0.62.4 (build 140) is the newest version.")
        #expect(message.cancel == nil)
        #expect(message.action == .none)
        #expect(UpdateCheck.message(.upToDate(version: "0.62.4", build: nil), name: "Hotsauce").text == "Hotsauce 0.62.4 is the newest version.")
        #expect(UpdateCheck.message(.upToDate(version: nil, build: nil), name: "Hotsauce").text == "This copy of Hotsauce is the newest version.")
        #expect(UpdateCheck.message(.newer(.none), name: "Hotsauce") == UpdateCheck.message(.upToDate(version: nil, build: nil), name: "Hotsauce"))
    }

    /// Morgan, Dec 12: a check that finds nothing while the workspace runs a newer Hotsauce looked
    /// like a missed update. It now says the screens come from the workspace.
    @Test func saysTheScreensComeFromTheWorkspace() {
        let message = UpdateCheck.message(.upToDate(version: "0.82.1", build: "190", server: "0.83.1"), name: "Hotsauce")
        #expect(message.title == "The Mac app is up to date")
        #expect(message.text == "Hotsauce 0.82.1 (build 190) is the newest Mac app. Hotsauce 0.83.1 comes from your workspace, so its screens update on their own. Press ⌘R if one looks out of date.")
        #expect(message.action == .none)
        // The same number on both, or no number from the workspace: the plain reply.
        #expect(UpdateCheck.message(.upToDate(version: "0.83.1", build: "192", server: "0.83.1"), name: "Hotsauce").text == "Hotsauce 0.83.1 (build 192) is the newest version.")
        #expect(UpdateCheck.message(.upToDate(version: "0.82.1", build: "190", server: nil), name: "Hotsauce").title == "You’re up to date")
        #expect(UpdateCheck.message(.upToDate(version: "0.82.1", build: "190", server: "not a version"), name: "Hotsauce").title == "You’re up to date")
    }

    @Test func readsTheWorkspaceVersion() {
        #expect(AppVersion.serverVersion(healthJSON: Data(#"{"ok":true,"version":"0.83.1"}"#.utf8)) == "0.83.1")
        #expect(AppVersion.serverVersion(healthJSON: Data(#"{"ok":true}"#.utf8)) == nil)
        #expect(AppVersion.serverVersion(healthJSON: Data("nope".utf8)) == nil)
    }

    @Test func offersTheRestartWhenReady() {
        let message = UpdateCheck.message(.newer(.ready("0.63.0")), name: "Hotsauce")
        #expect(message.title == "Hotsauce 0.63.0 is ready")
        #expect(message.button == "Restart Now")
        #expect(message.cancel == "Later")
        #expect(message.action == .restart)
    }

    @Test func waitsWhileDownloadingAndFallsBackToTheDownload() {
        let downloading = UpdateCheck.message(.newer(.downloading("0.63.0")), name: "Hotsauce")
        #expect(downloading.title == "Downloading Hotsauce 0.63.0…")
        #expect(downloading.action == .none)
        let available = UpdateCheck.message(.newer(.available("0.63.0")), name: "Hotsauce")
        #expect(available.title == "Hotsauce 0.63.0 is out")
        #expect(available.button == "Download")
        #expect(available.action == .download)
    }

    @Test func explainsWhyItCouldNotCheck() {
        #expect(UpdateCheck.message(.noWorkspace, name: "Hotsauce").title == "Connect to a workspace first")
        #expect(UpdateCheck.message(.unreachable, name: "Hotsauce").title == "Couldn’t check for updates")
        #expect(UpdateCheck.message(.unreachable).action == .none)
        #expect(UpdateCheck.message(.notOffered, name: "Hotsauce").title == "No updates offered here")
        #expect(UpdateCheck.message(.unversioned, name: "Hotsauce").title == "Can’t check this build")
    }

    @Test func versionTextIgnoresJunk() {
        #expect(UpdateCheck.versionText("0.62.4", build: "140") == "0.62.4 (build 140)")
        #expect(UpdateCheck.versionText("0.62.4", build: "abc") == "0.62.4")
        #expect(UpdateCheck.versionText("dev", build: "140") == nil)
    }

    @Test func aboutLinksToTheSource() {
        #expect(AboutInfo.sourceURL.absoluteString == "https://github.com/hotsauce-suite/hotsauce")
        #expect(AboutInfo.sourceLabel == "github.com/hotsauce-suite/hotsauce")
    }

    @Test func checksAfterWakingWhenDue() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        #expect(UpdateCheck.dueOnWake(lastCheck: nil, now: now))
        #expect(UpdateCheck.dueOnWake(lastCheck: now.addingTimeInterval(-15 * 60), now: now))
        #expect(!UpdateCheck.dueOnWake(lastCheck: now.addingTimeInterval(-600), now: now))
    }

    @Test func waitsLongerAfterEachFailedDownloadOfOneVersion() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let first = UpdateCheck.RetryAfterFailure.after(nil, version: "0.80.0", now: now)
        #expect(first.wait == 600)
        #expect(first.holds("0.80.0", now: now.addingTimeInterval(599)))
        #expect(!first.holds("0.80.0", now: now.addingTimeInterval(600)))
        #expect(!first.holds("0.80.1", now: now))
        let second = UpdateCheck.RetryAfterFailure.after(first, version: "0.80.0", now: now)
        #expect(second.wait == 1_200)
        var wait = second
        for _ in 0..<10 { wait = .after(wait, version: "0.80.0", now: now) }
        #expect(wait.wait == 7_200)
        #expect(UpdateCheck.RetryAfterFailure.after(wait, version: "0.80.1", now: now).wait == 600)
    }

    @Test func checksOftenEnoughForANewBuildWithinAQuarterHour() {
        #expect(UpdateCheck.interval == 15 * 60)
        let now = Date(timeIntervalSince1970: 1_000_000)
        #expect(UpdateCheck.due(lastCheck: now.addingTimeInterval(-UpdateCheck.onActivate), now: now, every: UpdateCheck.onActivate))
        #expect(!UpdateCheck.due(lastCheck: now.addingTimeInterval(-60), now: now, every: UpdateCheck.onActivate))
    }
}
