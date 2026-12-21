import AppKit
import DictateCore
import ServiceManagement

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let settings = Settings()
    private let historyStore = HistoryStore()
    private lazy var controller = DictationController(settings: settings, history: historyStore)
    private lazy var monitor: HotkeyMonitor = {
        let monitor = HotkeyMonitor(hotkey: settings.hotkey, writeOutHotkey: settings.writeOutHotkey)
        monitor.mouseButton = MouseButton.saved()
        return monitor
    }()
    lazy var screenshots = ScreenshotController()
    lazy var recentScreenshotsMenu = RecentScreenshotsMenu { [unowned self] in self.screenshots }
    private let onboarding = OnboardingWindow()
    /// The setup window's Location button: asks macOS the way Today's weather does.
    private let setupLocation = LocationService()
    let mainWindow = MainWindow()
    private var pruneTimer: Timer?
    /// A newer Mac app the server offers, got ready quietly and swapped in on a click
    /// (docs/PLAN-mac-self-update.md); its state is the menu bar menu's update entry.
    private let updater = Updater()
    private var updateTimer: Timer?
    private var statusItem: NSStatusItem!
    private var healthTimer: Timer?
    /// The suite's window; its page also answers the meeting reminders' calendar calls.
    lazy var suite = SuiteWindow(server: suiteServer)
    /// Background music in the menus (docs/PLAN-background-music.md M9).
    lazy var musicMenu = MusicMenu(suite: { [unowned self] in self.suite })
    /// Shared top-right floating card for proactive meeting reminders and active-call offers.
    private let callOffer = CallOffer()
    private lazy var reminders = Reminders(suite: suite, offer: callOffer) { [weak self] in self?.settings.meetingReminders ?? false }
    /// The suite's own notifications, shown by the app (docs/PLAN-mac-notifications.md).
    private lazy var serverNotices = ServerNoticesPoller(suite: suite) { [weak self] in self?.settings.meetingReminders ?? false }
    /// Needs you's count on the Dock and menu bar, and its items in the menu (docs/PLAN-needs-you.md R8).
    private lazy var needsYou = NeedsYouPoller(
        suite: suite,
        showCount: { [weak self] in self?.settings.needsYouCount ?? true },
        changed: { [weak self] in self?.updateCount() }
    )
    /// Screen breaks over every display, with or without the window (docs/PLAN-breaks.md B12).
    private let breaks = BreakController()
    /// A `CallDetector` on macOS 14.2+ (stored untyped for the availability check).
    private var callDetector: AnyObject?

    /// The server in Settings, else the one this Mac is connected to; nil on a fresh Mac, which the
    /// setup window then asks for (docs/PLAN-mac-onboarding.md R1). The one app serves every
    /// organization, so there's no built-in address; connecting from a link always asks first and
    /// names the address, since the window grants it the camera and microphone.
    private var suiteServer: URL? {
        ServerAddress.windowServer(setting: settings.suiteServer, connection: ConnectionStore.connection()?.server)
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        // hearth-dictate://connect?… from the Dictate page, and deep links (hearth://<path>),
        // before or after launch.
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleURL(_:reply:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
    }

    /// Loads the downloaded offline model shortly after launch, and as soon as a download ends,
    /// so the first offline dictation isn't the slow one (docs/PLAN-offline-speech-model.md).
    private func warmOfflineModel() {
        let store = SpeechModelStore.shared
        store.onChange = { state in
            guard state == .installed, let folder = store.installedFolder else { return }
            Task.detached(priority: .userInitiated) { await CohereSpeech.shared.warm(folder) }
        }
        guard let folder = store.installedFolder else { return }
        Task.detached(priority: .userInitiated) {
            try? await Task.sleep(nanoseconds: 500_000_000)
            await CohereSpeech.shared.warm(folder)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // A volume left lowered by a dictation that never finished (a crash) is put back (R12).
        OutputVolume.restoreLeftover()
        // AirPods left in call mode by a crash or force-quit go back to music mode.
        HeadsetReady.shared.releaseLeftover()
        warmOfflineModel()
        NSApp.mainMenu = makeMainMenu()
        // The Dock icon the member picked last time (docs/PLAN-app-icon.md I6).
        DockIcon.restore()
        suite.showMessage = { [weak self] in self?.controller.showMessage($0) }
        if !Brand.isVoice {
            suite.breaksMessage = { [weak self] in self?.breaks.received($0) }
            suite.holdBreaks = { [weak self] in self?.breaks.hold($0, $1) }
            breaks.start()
        }
        suite.updateState = { [weak self] in self?.updater.state ?? .none }
        suite.installUpdate = { [weak self] in self?.installUpdate() }
        // A pushed new build (docs/PLAN-mac-update-push.md R3): at most one check every 30 seconds,
        // however many pages ask; one that comes sooner checks when the 30 seconds are up, since
        // the check just before may have seen the build before this one.
        suite.checkForUpdate = { [weak self] in
            guard let self, !self.pushedCheckWaiting else { return }
            let last = self.lastUpdateCheck ?? .distantPast
            let wait = max(0, 30 - Date().timeIntervalSince(last))
            self.pushedCheckWaiting = true
            DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
                MainActor.assumeIsolated {
                    self?.pushedCheckWaiting = false
                    self?.checkForUpdate()
                }
            }
        }
        updater.onChange = { [weak self] in self?.updateStateChanged($0) }
        reminders.installUpdate = { [weak self] in self?.installUpdate() }
        reminders.showUpdate = { [weak self] in
            self?.suite.show()
            self?.suite.open(path: "/settings/apps")
        }
        suite.handleAppLink = { [weak self] in self?.openAppLink($0.absoluteString, fromPage: true) }
        suite.signInWithBrowser = { [weak self] in self?.startBrowserSignIn() }
        suite.serverMoved = { [weak self] old, new in self?.serverMoved(from: old, to: new) }
        suite.changeWorkspace = { [weak self] in self?.onboarding.showWorkspace() }
        suite.signedIn = { [weak self] in
            self?.settings.appSignedIn = true
            self?.onboarding.model.refresh()
            // Back to the setup window's next step, over the window that's finishing the sign-in.
            if self?.onboarding.isVisible == true { self?.onboarding.show(atFirstUnfinished: false) }
        }
        suite.dictateNeeded = { server in DictateHandoff.needed(connection: ConnectionStore.connection()?.server, server: server) }
        suite.connectDictate = { [weak self] token, server, done in self?.connectFromSignIn(token: token, server: server, done: done) }
        statusItem = Self.makeStatusItem()
        statusItem.isVisible = settings.showInMenuBar
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
        controller.onChange = { [weak self] in
            guard let self else { return }
            self.updateIcon()
            // The page's music waits while this Mac dictates (M10); held from just before the
            // microphone starts (willRecord) until the recording ends or fails.
            if case .recording = self.controller.status {
                self.suite.holdMusic(.dictate, true)
            } else {
                self.suite.holdMusic(.dictate, false)
            }
        }
        controller.willRecord = { [weak self] in self?.suite.holdMusic(.dictate, true) }
        // Settings → This Mac → Test dictation key (docs/PLAN-fast-shortcut.md, R7).
        controller.onTest = { [weak self] event in self?.suite.tellDictationTest(event) }
        updateIcon()

        monitor.handler = { [weak self] event in self?.controller.handle(event) ?? false }
        // Asked on the key tap's thread, which never waits for this one (docs/PLAN-fast-shortcut.md).
        monitor.isSendKey = { keyCode, flags in DictatePrefs.sendKey().matches(keyCode: keyCode, flags: flags) }
        controller.onArmedChange = { [weak self] recording, sendReady in
            self?.monitor.updateArmed {
                $0.recording = recording
                $0.sendReady = sendReady
            }
        }
        if !Brand.isVoice {
            screenshots.onCapturingChange = { [weak self] capturing in self?.monitor.updateArmed { $0.capturing = capturing } }
            monitor.screenshotShortcut = screenshots.shortcut
            monitor.screenshotHandler = { [weak self] key in self?.screenshots.handle(key) ?? false }
            screenshots.showMessage = { [weak self] in self?.controller.showMessage($0) }
            screenshots.relaunch = { [weak self] in self?.relaunch() }
            screenshots.sharePage = { [weak self] name, png in await self?.suite.shareScreenshot(name: name, png: png) }
            screenshots.suiteHost = { [weak self] in self?.suite.server?.host }
        }
        startMonitor()

        onboarding.model.connect = { [weak self] code, done in self?.connect(code: code, fromLink: false, done: done) }
        onboarding.model.openDictatePage = { [weak self] in self?.openDictatePage() }
        onboarding.model.isConnected = { ConnectionStore.connection() != nil }
        onboarding.model.account = { ConnectionStore.connection()?.account }
        onboarding.model.hotkeyReady = { [weak self] in self?.shortcutListening ?? false }
        onboarding.model.hotkeyName = { [weak self] in self?.shortcutConflict ?? self?.settings.hotkey.title ?? "" }
        onboarding.model.relaunch = { [weak self] in self?.relaunch() }
        onboarding.model.startHotkey = { [weak self] in
            if Permissions.accessibilityGranted { self?.monitor.start() }
        }
        onboarding.model.requestLocation = { [weak self] in
            self?.setupLocation.request { _ in self?.onboarding.model.refresh() }
        }
        onboarding.model.needsNotifications = { [weak self] in self?.needsNotifications ?? true }
        onboarding.model.isMenuBarIconHidden = { [weak self] in
            guard let self else { return false }
            return self.settings.showInMenuBar && !self.menuBarIconShown
        }
        onboarding.model.stepCompleted = { [weak self] in self?.bringSetupForward() }
        onboarding.model.workspace = { [weak self] in self?.suiteServer }
        onboarding.model.saveWorkspace = { [weak self] server in self?.saveWorkspace(server) }
        onboarding.model.signIn = { [weak self] in self?.startBrowserSignIn() }
        onboarding.model.isSignedIn = { [weak self] in
            // A Dictate connection counts only for the workspace it's connected to.
            let connection = ConnectionStore.connection()?.server
            return SetupFlow.signedIn(appSignIn: self?.settings.appSignedIn ?? false,
                                      dictateConnected: connection != nil && connection == self?.suiteServer)
        }
        onboarding.model.openSuite = { [weak self] in
            self?.suite.show()
            self?.suite.open(path: Brand.homePath)
        }
        // Once: a Mac set up before the setup steps counts as signed in (R12).
        if let migrated = SetupFlow.migratedSignIn(alreadyMigrated: settings.setupStepsMigrated,
                                                   hasOnboarded: settings.hasOnboarded, hasWorkspace: suiteServer != nil) {
            if migrated { settings.appSignedIn = true }
            settings.setupStepsMigrated = true
        }
        onboarding.model.notInApplications = {
            let path = Bundle.main.bundlePath
            return path.contains("/AppTranslocation/") || path.hasPrefix("/Volumes/")
        }
        onboarding.onClose = { [weak self] in self?.settings.hasOnboarded = true }
        wireMainWindow()
        wireMacSettings()
        controller.onHistoryChange = { [weak self] in
            if self?.mainWindow.isVisible == true { self?.mainWindow.model.reloadRecords() }
            self?.suite.dictationsChanged()
        }
        pruneHistory()
        pruneTimer = Timer.scheduledTimer(withTimeInterval: 6 * 3_600, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.pruneHistory() }
        }
        checkForUpdate()
        updateTimer = Timer.scheduledTimer(withTimeInterval: UpdateCheck.interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkForUpdate() }
        }
        // Switching to the app checks too, so a build published minutes ago is offered at once.
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, UpdateCheck.due(lastCheck: self.lastUpdateCheck, now: Date(), every: UpdateCheck.onActivate) else { return }
                self.checkForUpdate()
            }
        }
        // AirPods held ready for dictation go back to music mode before the Mac sleeps.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
            HeadsetReady.shared.releaseNow()
        }
        // Timers don't count sleep, so a Mac that sleeps every night could go days without a
        // check; check again a minute after waking (the network is back by then) when it's due.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(60))
                guard let self, UpdateCheck.dueOnWake(lastCheck: self.lastUpdateCheck, now: Date()) else { return }
                self.checkForUpdate()
            }
        }
        // A login item starts quietly: the suite loads (for reminders) without its window. A Mac
        // with no workspace yet loads nothing; the setup window asks for one.
        if suiteServer == nil {
            // A setup link that launched the app already opened the step with its address.
            if !onboarding.isVisible { onboarding.showWorkspace() }
            return finishLaunching()
        } else if launchedAsLoginItem {
            suite.loadIfNeeded()
        } else {
            suite.show()
        }
        showSetupIfAnythingIsMissing()
        finishLaunching()
    }

    private func finishLaunching() {
        reminders.start()
        serverNotices.start()
        if !Brand.isVoice { needsYou.start() }
        if #available(macOS 14.2, *) {
            let detector = CallDetector(suite: suite, reminders: reminders, offer: callOffer) { [weak self] in self?.settings.offerCallNotes ?? false }
            detector.start()
            callDetector = detector
        }
        if !Brand.isVoice { retireOldCopy() }
        refreshLoginItemIfMoved()
    }

    /// Whether this copy is installed: directly in an Applications folder (not the disk image,
    /// a translocated path or a build folder).
    private var isInstalled: Bool {
        let folder = Bundle.main.bundleURL.standardizedFileURL.deletingLastPathComponent()
        return (FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask)
            + FileManager.default.urls(for: .applicationDirectory, in: .userDomainMask))
            .contains { $0.standardizedFileURL == folder }
    }

    /// Up to 0.2 the app was HearthDictate.app, then Hearth.app. Installed as <Name>.app, an old copy (the same
    /// app, same bundle id) would still show in Spotlight and could answer links, so it is quit if
    /// it's running and goes to the Trash: only from an installed copy, only an app with this
    /// bundle id.
    private func retireOldCopy() {
        guard isInstalled else { return }
        let me = Bundle.main.bundleURL.standardizedFileURL
        let applications = FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask)
            + FileManager.default.urls(for: .applicationDirectory, in: .userDomainMask)
        for folder in applications {
            for oldName in ["HearthDictate.app", "Hearth.app"] {
            let old = folder.appendingPathComponent(oldName).standardizedFileURL
            guard old != me, FileManager.default.fileExists(atPath: old.path),
                  Bundle(url: old)?.bundleIdentifier == Bundle.main.bundleIdentifier
            else { continue }
            let running = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
                .filter { $0.bundleURL?.standardizedFileURL == old }
            running.forEach { $0.terminate() }
            // Give it a moment to quit (it flushes its history), then trash it.
            DispatchQueue.main.asyncAfter(deadline: .now() + (running.isEmpty ? 0 : 3)) {
                running.filter { !$0.isTerminated }.forEach { $0.forceTerminate() }
                try? FileManager.default.trashItem(at: old, resultingItemURL: nil)
            }
            }
        }
    }

    /// Open at login points at the app where it was turned on; after a rename or move, register
    /// it again so the next login opens this copy. Only for an installed copy, and the new path is
    /// remembered only once that worked, so a failure is retried at the next launch.
    private func refreshLoginItemIfMoved() {
        let defaults = UserDefaults.standard
        let path = Bundle.main.bundlePath
        guard isInstalled, defaults.string(forKey: "lastBundlePath") != path else { return }
        guard SMAppService.mainApp.status == .enabled else {
            defaults.set(path, forKey: "lastBundlePath")
            return
        }
        do {
            try? SMAppService.mainApp.unregister()
            try SMAppService.mainApp.register()
            defaults.set(path, forKey: "lastBundlePath")
        } catch {
            controller.showMessage("Couldn’t update Open at login — turn it on again in Settings")
        }
    }

    /// A login item starts quietly; a launch by the member opens the window.
    private var launchedAsLoginItem: Bool {
        let event = NSAppleEventManager.shared().currentAppleEvent
        return event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }

    private func pruneHistory() {
        historyStore.prune(retentionDays: settings.retentionDays)
        suite.dictationsChanged()
    }

    /// A member can sign in as someone else and decline to replace Dictate's connection.
    /// Authenticate the current window on every history operation, including copy and paste.
    private func withWebHistoryOwner(_ reply: @escaping (Any?) -> Void, perform: @escaping (DictationOwner) -> Void) {
        guard let connection = ConnectionStore.connection(), connection.server == suite.server,
              let owner = connection.owner else { return reply(nil) }
        Task { @MainActor [weak self] in
            guard let self, let response = await self.suite.apiGet("/api/dictation/words"),
                  connection == ConnectionStore.connection(),
                  owner.matchesWebSession(server: self.suite.server, status: response.status, body: response.body)
            else { return reply(nil) }
            perform(owner)
        }
    }

    /// Settings → This Mac (docs/PLAN-one-settings.md): the page changes the app's settings through
    /// the same actions the Dictate window's Settings had, confirmations included (R7), then reads
    /// them all back.
    private func wireMacSettings() {
        let model = mainWindow.model
        suite.macSettings = { [weak self] request, reply in
            guard let self else { return reply(nil) }
            let answer = { self.macSettingsSnapshot { reply($0.reply) } }
            switch request {
            case .hello, .get, .helloDictations:
                answer()
            case let .dictations(range, search):
                self.withWebHistoryOwner(reply) { owner in
                    var result = DictationsReply.build(records: self.historyStore.records(for: owner), range: range, search: search, icon: AppIcons.dataURL(for:))
                    result["account"] = owner.account
                    reply(result)
                }
            case let .dictation(id, action):
                self.withWebHistoryOwner(reply) { owner in
                    guard let record = self.historyStore.records(for: owner).first(where: { $0.id == id }) else { return reply(nil) }
                    switch action {
                    case .copy: model.copy(record.text)
                    case .paste: model.paste(record.text)
                    }
                    reply(["ok": true])
                }
            case let .updateDictation(id, text, cleaned):
                self.withWebHistoryOwner(reply) { owner in
                    guard self.historyStore.records(for: owner).contains(where: { $0.id == id }),
                          self.historyStore.update(id: id, text: text, cleaned: cleaned) != nil else { return reply(nil) }
                    if self.mainWindow.isVisible { self.mainWindow.model.reloadRecords() }
                    self.suite.dictationsChanged()
                    reply(["ok": true])
                }
            case let .set(change):
                switch change {
                case let .hotkey(hotkey): model.setHotkey(hotkey)
                case let .mode(mode): model.setMode(mode)
                case let .edgeGlow(on): model.setEdgeGlow(on)
                case let .meetingReminders(on): model.setMeetingReminders(on)
                case let .offerCallNotes(on): model.setOfferCallNotes(on)
                case let .openAtLogin(on): model.setLaunchAtLogin(on)
                case let .showInMenuBar(on):
                    model.setShowInMenuBar(on)
                    // macOS places the icon a moment later; read whether it's hidden after that.
                    if on { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { answer() } }
                case let .historyDays(days): model.setRetention(days)
                case let .microphone(uid):
                    // Only one this Mac has now; anything else keeps the choice as it was.
                    if uid == nil || AudioInputs.all().contains(where: { $0.id == uid }) {
                        self.settings.microphoneUID = uid
                    }
                case let .microphonePriority(uids):
                    self.settings.microphonePriority = uids
                case let .quietAudio(choice): self.settings.quietAudio = choice
                case let .mouseButton(button):
                    MouseButton.save(button)
                    self.monitor.mouseButton = button
                    self.refreshShortcuts()
                case .keepMicReady:
                    WarmMic.set(false)
                case let .needsYouCount(on):
                    if !Brand.isVoice {
                        self.settings.needsYouCount = on
                        self.needsYou.apply()
                    }
                case let .liveText(choice):
                    self.settings.liveText = choice
                case let .writeOutHotkey(key):
                    self.settings.writeOutHotkey = (key == self.settings.hotkey) ? nil : key
                    self.monitor.writeOutHotkey = self.settings.writeOutHotkey
                    self.refreshShortcuts()
                case .screenshotShortcut, .screenshotCopy, .screenshotSave, .screenshotPreview:
                    if !Brand.isVoice {
                        self.screenshots.apply(change)
                        self.monitor.screenshotShortcut = self.screenshots.shortcut
                    }
                }
                answer()
            case let .action(action):
                switch action {
                case .allowMicrophone:
                    Permissions.requestMicrophone { _ in answer() }
                case .allowAccessibility:
                    Permissions.requestAccessibility()
                    answer()
                case .allowLocation:
                    // Answer now: the position can take minutes (an unanswered prompt). The page
                    // reads again when the window comes back to the front after macOS's prompt.
                    if !Brand.isVoice { self.setupLocation.request { _ in } }
                    answer()
                case .allowNotifications, .openNotificationSettings:
                    Permissions.notificationsState { state in
                        if action == .allowNotifications, NotificationsBridge.step(for: state) == .ask {
                            Permissions.requestNotifications { _ in answer() }
                        } else {
                            Permissions.openNotificationSettings()
                            answer()
                        }
                    }
                case .runSetup:
                    self.onboarding.replay()
                    answer()
                case .clearHistory:
                    model.clearHistory()
                    answer()
                case .disconnect:
                    model.disconnect()
                    answer()
                case .resetScreenshotShortcut, .chooseScreenshotFolder, .showScreenshotFolder:
                    if Brand.isVoice {
                        answer()
                    } else {
                        self.screenshots.perform(action) {
                            self.monitor.screenshotShortcut = self.screenshots.shortcut
                            answer()
                        }
                    }
                }
            }
        }
    }

    /// The settings as This Mac shows them, read now.
    private func macSettingsSnapshot(_ done: @escaping (MacSettingsBridge.Snapshot) -> Void) {
        Permissions.notificationsState { [weak self] notifications in
            guard let self else { return }
            var snapshot = MacSettingsBridge.Snapshot(
                hotkey: self.settings.hotkey,
                mode: self.settings.mode,
                edgeGlow: self.settings.edgeGlow,
                meetingReminders: self.settings.meetingReminders,
                offerCallNotes: self.settings.offerCallNotes,
                callNotesSupported: { if #available(macOS 14.2, *) { return true } else { return false } }(),
                openAtLogin: SMAppService.mainApp.status == .enabled,
                showInMenuBar: self.settings.showInMenuBar,
                menuBarIconHidden: self.settings.showInMenuBar && !self.menuBarIconShown,
                historyDays: self.settings.retentionDays,
                microphoneChoice: self.settings.microphoneUID,
                microphones: AudioInputs.all(),
                microphone: Permissions.microphoneGranted,
                accessibility: Permissions.accessibilityGranted,
                location: Brand.isVoice ? true : Permissions.locationAllowed,
                notifications: notifications,
                connected: ConnectionStore.connection() != nil,
                account: ConnectionStore.connection()?.account
            )
            snapshot.screenshots = Brand.isVoice ? nil : self.screenshots.settingsSnapshot
            snapshot.quietAudio = self.settings.quietAudio
            snapshot.mouseButton = MouseButton.saved()
            snapshot.needsYouCount = Brand.isVoice ? false : self.settings.needsYouCount
            snapshot.liveText = self.settings.liveText
            snapshot.writeOutHotkey = self.settings.writeOutHotkey
            snapshot.microphonePriority = self.settings.microphonePriority
            done(snapshot)
        }
    }

    private func wireMainWindow() {
        let model = mainWindow.model
        model.reload = { [weak self] in
            guard let self else { return }
            // Assigned only when changed: each assignment redraws the window.
            func set<T: Equatable>(_ keyPath: ReferenceWritableKeyPath<MainModel, T>, _ value: T) {
                if model[keyPath: keyPath] != value { model[keyPath: keyPath] = value }
            }
            set(\.hotkey, self.settings.hotkey)
            set(\.mode, self.settings.mode)
            set(\.retentionDays, self.settings.retentionDays)
            set(\.microphone, Permissions.microphoneGranted)
            set(\.accessibility, Permissions.accessibilityGranted)
            set(\.listening, self.shortcutListening)
            set(\.showInMenuBar, self.settings.showInMenuBar)
            set(\.edgeGlow, self.settings.edgeGlow)
            set(\.menuBarIconShown, self.menuBarIconShown)
            let connection = ConnectionStore.connection()
            set(\.account, connection.map { $0.account ?? "this Mac" })
            set(\.server, connection?.server.absoluteString ?? "None")
            let suiteServer = self.suiteServer?.absoluteString ?? ""
            if model.suiteServer != suiteServer {
                model.suiteServer = suiteServer
                model.suiteServerDraft = suiteServer
            }
            set(\.meetingReminders, self.settings.meetingReminders)
            set(\.offerCallNotes, self.settings.offerCallNotes)
            self.reminders.authorizationStatus { status in
                set(\.notificationsAllowed, status != .denied)
            }
        }
        model.reloadRecords = { [weak self] in
            guard let self else { return }
            model.records = self.historyStore.records.heard
            // Asks a system service, so not on the 2 s tick.
            model.launchAtLogin = SMAppService.mainApp.status == .enabled
        }
        model.copy = { Inserter.copy($0) }
        model.paste = { [weak self] text in
            // Back to the app the member was in, then paste there.
            NSApp.hide(nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                if Inserter.insert(text, into: nil) == .copied { self?.controller.showMessage("Copied — press ⌘V") }
            }
        }
        model.setHotkey = { [weak self] hotkey in
            self?.settings.hotkey = hotkey
            self?.monitor.hotkey = hotkey
            self?.monitor.writeOutHotkey = self?.settings.writeOutHotkey
            self?.refreshShortcuts()
            model.reload()
        }
        model.setMode = { [weak self] mode in
            self?.settings.mode = mode
            self?.controller.clearOneOffMode()
            model.reload()
        }
        model.setLaunchAtLogin = { [weak self] on in
            do {
                if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            } catch {
                self?.controller.showMessage("Couldn’t change Launch at login")
            }
            model.reloadRecords()
        }
        model.setShowInMenuBar = { [weak self] on in
            guard let self else { return }
            self.settings.showInMenuBar = on
            self.statusItem.isVisible = on
            model.reload()
        }
        model.setRetention = { [weak self] days in
            guard let self else { return }
            let cutoff = Date().addingTimeInterval(-Double(days) * 86_400)
            let lost = self.historyStore.records.filter { $0.date < cutoff }.count
            if lost > 0 {
                let alert = NSAlert()
                alert.messageText = "Delete \(lost) older \(lost == 1 ? "dictation" : "dictations")?"
                alert.informativeText = "Keeping history for \(days) days removes everything older, now. This can’t be undone."
                alert.addButton(withTitle: "Delete and keep \(days) days")
                alert.addButton(withTitle: "Cancel")
                guard alert.runModal() == .alertFirstButtonReturn else {
                    model.reload()
                    return
                }
            }
            self.settings.retentionDays = days
            self.pruneHistory()
            model.reload()
            model.reloadRecords()
        }
        model.clearHistory = { [weak self] in
            let alert = NSAlert()
            alert.messageText = "Clear all dictation history on this Mac?"
            alert.informativeText = "This can’t be undone. Your word lists aren’t affected."
            alert.addButton(withTitle: "Clear history")
            alert.addButton(withTitle: "Cancel")
            guard alert.runModal() == .alertFirstButtonReturn else { return }
            self?.historyStore.clear()
            self?.suite.dictationsChanged()
            model.reloadRecords()
        }
        model.disconnect = { [weak self] in
            self?.disconnect()
            model.reload()
        }
        model.openWeb = { [weak self] in self?.openDictatePage() }
        model.openSuite = { [weak self] in self?.suite.show() }
        model.setSuiteServer = { [weak self] text in
            guard let self else { return nil }
            guard let server = Workspace.origin(fromInput: text) else {
                return "Enter your workspace’s address, like team.example.com (http only for localhost)."
            }
            if self.settings.suiteServer != server {
                self.settings.appSignedIn = false
                self.browserSignIn = nil
                self.signInSheet.cancel()
            }
            self.settings.suiteServer = server
            self.suite.setServer(server)
            self.updater.offer(nil, server: nil)
            self.checkForUpdate()
            model.reload()
            return nil
        }
        model.setEdgeGlow = { [weak self] on in
            self?.settings.edgeGlow = on
            model.reload()
        }
        model.setMeetingReminders = { [weak self] on in
            guard let self else { return }
            self.settings.meetingReminders = on
            if on { self.reminders.requestAuthorization { _ in model.reload() } }
            else { self.reminders.check() }
            model.reload()
        }
        model.setOfferCallNotes = { [weak self] on in
            guard let self else { return }
            self.settings.offerCallNotes = on
            if on { self.reminders.requestAuthorization { _ in model.reload() } }
            model.reload()
        }
        model.openSetup = { [weak self] in self?.onboarding.show() }
        model.runSetupAgain = { [weak self] in self?.onboarding.replay() }
        model.requestMicrophone = { Permissions.requestMicrophone { _ in model.reload() } }
        model.requestAccessibility = { Permissions.requestAccessibility() }
    }

    func applicationWillTerminate(_ notification: Notification) {
        // History is written off the main thread; let the last write finish.
        historyStore.flush()
        // Quitting mid-dictation: put other apps' sound back now, not at the next launch.
        OutputVolume.restore()
        // AirPods held ready for dictation go back to music mode.
        HeadsetReady.shared.releaseNow(wait: true)
    }

    /// Opening the app while it runs (Finder, Spotlight, the Dock) shows the suite.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { suite.show() }
        return true
    }

    /// Files dropped on the app's icon, or opened with it (docs/PLAN-pdf-tools.md R10): they go to
    /// Personal files through the signed-in page, and PDFs open in PDF tools. Waits a moment at
    /// launch, so the window and its messages are set up first.
    func application(_ application: NSApplication, open urls: [URL]) {
        guard !Brand.isVoice else { return }
        let files = urls.filter(\.isFileURL)
        guard !files.isEmpty else { return }
        // Reading big files takes a moment: off the main thread, then back to show them.
        Task.detached(priority: .userInitiated) { [weak self] in
            let payload = DroppedFiles.payload(files)
            await MainActor.run {
                guard let self else { return }
                switch payload {
                case let .success(payload):
                    self.suite.openDroppedFiles(payload)
                case let .failure(failure):
                    self.suite.show()
                    self.controller.showMessage(DroppedFiles.message(failure))
                }
            }
        }
    }

    /// Right-click the Dock icon: the quick actions, like holding the app's icon on a phone
    /// (docs/PLAN-phone-shortcuts.md).
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        for entry in quickActionItems() { menu.addItem(entry) }
        if !Brand.isVoice, let recipes = recipesItem() { menu.addItem(recipes) }
        // In season only, like the web's Today banner (docs/PLAN-year-in-review.md R12).
        if !Brand.isVoice, YearInReview.seasonYear(Date()) != nil {
            menu.addItem(.separator())
            menu.addItem(item(YearInReview.title, #selector(openYearInReview)))
        }
        return menu
    }

    private func quickActionItems() -> [NSMenuItem] {
        QuickActions.active().enumerated().map { index, action in
            let entry = item(action.title, #selector(runQuickAction(_:)))
            entry.tag = index
            return entry
        }
    }

    /// A Recipes submenu with the member's recipes (docs/PLAN-recipes.md R13); nil until the page
    /// has told the app what they are.
    private func recipesItem() -> NSMenuItem? {
        let recipes = suite.recipes
        guard !recipes.isEmpty else { return nil }
        let submenu = NSMenu(title: RecipesBridge.menuTitle)
        for recipe in recipes {
            let entry = item(recipe.name, #selector(runRecipe(_:)))
            entry.representedObject = recipe.id
            submenu.addItem(entry)
        }
        let parent = NSMenuItem(title: RecipesBridge.menuTitle, action: nil, keyEquivalent: "")
        parent.submenu = submenu
        return parent
    }

    @objc private func runRecipe(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        NSApp.activate(ignoringOtherApps: true)
        suite.show()
        suite.open(path: RecipesBridge.path(for: id))
    }

    @objc private func runQuickAction(_ sender: NSMenuItem) {
        let actions = QuickActions.active()
        guard actions.indices.contains(sender.tag) else { return }
        var path = actions[sender.tag].path
        if path.hasPrefix("/links/save") {
            path = QuickActions.saveLinkPath(clipboard: NSPasteboard.general.string(forType: .string))
        }
        NSApp.activate(ignoringOtherApps: true)
        suite.show()
        suite.open(path: path)
    }

    /// Closing the windows doesn't quit: dictation and reminders keep running.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// Back to the setup window after a step is done elsewhere (System Settings, the browser),
    /// but never in the middle of a dictation, and only if the window is still open.
    private func bringSetupForward() {
        guard onboarding.isVisible, !controller.isRecording, !controller.isBusy else { return }
        onboarding.show(atFirstUnfinished: false)
    }

    private var isReady: Bool {
        Permissions.microphoneGranted && shortcutListening && ConnectionStore.connection() != nil
    }

    /// Starts the key tap, then keeps checking: Accessibility can be granted (or revoked) while
    /// the app runs, and macOS can switch a tap off. Never stops, so nothing fails silently.
    private func startMonitor() {
        monitor.start()
        healthTimer?.invalidate()
        healthTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkHealth() }
        }
        checkHealth()
    }

    static var statusItemName: String { Brand.supportFolderName }

    /// The menu bar icon. A fixed autosave name keeps its place across launches; the first time,
    /// it is placed near the right edge, beside Control Center, rather than at the left end of the
    /// icons where a MacBook's camera notch hides it. The member can't drag it out by mistake.
    private static func makeStatusItem() -> NSStatusItem {
        let defaults = UserDefaults.standard
        let positionKey = "NSStatusItem Preferred Position \(statusItemName)"
        if defaults.object(forKey: positionKey) == nil { defaults.set(120.0, forKey: positionKey) }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.autosaveName = statusItemName
        item.behavior = []
        return item
    }

    /// Whether the icon is actually on screen: false when the setting is off, when macOS's
    /// Menu Bar settings don't allow it, or when the notch or a full menu bar covers it.
    var menuBarIconShown: Bool {
        guard statusItem.isVisible, let window = statusItem.button?.window else { return false }
        return window.occlusionState.contains(.visible) && NSScreen.screens.contains { $0.frame.intersects(window.frame) }
    }

    // Keep claims across health checks. A second edition can use other keys and
    // automatically takes over an available key on the next check after release.
    private var shortcuts: [String: ShortcutLease] = [:]
    private var shortcutConflict: String?

    private func refreshShortcuts() {
        let ready = monitor.isRunning && Permissions.microphoneGranted && ConnectionStore.connection() != nil
        let keys = [settings.hotkey] + [settings.writeOutHotkey].compactMap { $0 }
        let mouse = monitor.mouseButton.buttonNumber.map { "mouse-\($0)" }
        let requested = ready ? keys.map(\.rawValue) + [mouse].compactMap { $0 } : []
        for name in requested where shortcuts[name] == nil {
            shortcuts[name] = ShortcutLease(name: name)
        }
        let owned = Set(keys.filter { ready && shortcuts[$0.rawValue] != nil })
        monitor.updateOwnership(keys: owned, mouse: ready && mouse.map { shortcuts[$0] != nil } == true)
        shortcuts = shortcuts.filter { requested.contains($0.key) }
        var conflict: String?
        if ready, let unavailable = keys.first(where: { !owned.contains($0) }) {
            conflict = "\(unavailable.title) unavailable — choose another key or quit the other Hotsauce app"
        } else if ready, let mouse, shortcuts[mouse] == nil {
            conflict = "Mouse shortcut unavailable — choose another button or quit the other Hotsauce app"
        }
        if conflict != shortcutConflict {
            shortcutConflict = conflict
            if let conflict { controller.showMessage(conflict) }
            onboarding.model.refresh()
        }
    }

    private var shortcutListening: Bool {
        monitor.isRunning && (ConnectionStore.connection() == nil || shortcuts[settings.hotkey.rawValue] != nil)
    }

    private func checkHealth() {
        if !monitor.isRunning, Permissions.accessibilityGranted { monitor.start() }
        refreshShortcuts()
        if statusItem.isVisible != settings.showInMenuBar { statusItem.isVisible = settings.showInMenuBar }
        updateIcon()
        // What the app can see, for diagnosis with `defaults read <bundleId>`.
        let defaults = UserDefaults.standard
        defaults.set(Permissions.accessibilityGranted, forKey: "status.accessibility")
        defaults.set(Permissions.microphoneGranted, forKey: "status.microphone")
        defaults.set(shortcutListening, forKey: "status.hotkeyListening")
        defaults.set(ConnectionStore.connection() != nil, forKey: "status.connected")
        defaults.set(menuBarIconShown, forKey: "status.menuBarIconShown")
    }

    /// Some macOS versions only hand a key tap to an app after it restarts. Reopens by bundle id,
    /// not path: a copy run from the disk image or a translocated path may be gone by then.
    func relaunch() {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        // This copy by its path when installed (another copy with the same bundle id elsewhere
        // must not open instead); else by bundle id, as the disk image's copy may be gone by then.
        // Waits for this process to be gone (saving can take a moment), then opens.
        let pid = "\(ProcessInfo.processInfo.processIdentifier)"
        let bundleId = Bundle.main.bundleIdentifier ?? Brand.bundleId
        task.arguments = isInstalled
            ? ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; /usr/bin/open \"$0\"", Bundle.main.bundlePath, pid]
            : ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; /usr/bin/open -b \"$0\"", bundleId, pid]
        do {
            try task.run()
        } catch {
            controller.showMessage("Couldn’t restart — quit from the menu bar and open it again")
            return
        }
        NSApp.terminate(nil)
    }

    // MARK: Status item

    /// The menu bar icon is the Hotsauce bottle. Dimmed until Dictate is ready, ember while it listens,
    /// orange while it writes up; a warning triangle only for an error.
    private static let markImage = ProductMark.menuBarImage()
    private static let errorImage = NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: Brand.name) ?? markImage
    private static let accent = NSColor(name: nil) { appearance in
        let hex = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? Brand.accentDark : Brand.accentLight
        return NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                       blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }

    private func updateIcon() {
        guard let button = statusItem?.button else { return }
        let ready = ConnectionStore.connection() != nil && shortcutListening
        var image = Self.markImage
        var tint: NSColor?
        switch controller.status {
        case .idle: break
        case .recording: tint = Self.accent
        case .paused: tint = .systemYellow
        case .processing: tint = .systemOrange
        case .error: image = Self.errorImage
        }
        image.isTemplate = true
        if button.image !== image { button.image = image }
        if button.contentTintColor != tint { button.contentTintColor = tint }
        let dimmed = controller.status == .idle && !ready
        if button.appearsDisabled != dimmed { button.appearsDisabled = dimmed }
    }

    /// The Needs you count beside the bottle (docs/PLAN-needs-you.md R8); just the bottle at zero.
    private func updateCount() {
        guard !Brand.isVoice else { return }
        guard let button = statusItem?.button else { return }
        let count = needsYou.shownCount
        let title = count > 0 ? (NeedsYou.badge(count) ?? "") : ""
        if button.title != title {
            button.title = title
            button.imagePosition = title.isEmpty ? .imageOnly : .imageLeading
            statusItem.length = title.isEmpty ? NSStatusItem.squareLength : NSStatusItem.variableLength
        }
        button.setAccessibilityLabel(count > 0 ? "\(Brand.name), \(NeedsYou.heading(count))" : Brand.name)
    }

    private var statusLine: String {
        if ConnectionStore.connection() == nil { return "Dictate isn’t connected" }
        if !Permissions.microphoneGranted { return "Needs the microphone" }
        if !monitor.isRunning {
            return Permissions.accessibilityGranted ? "Can’t see the keyboard — quit and reopen" : "Needs Accessibility"
        }
        switch controller.status {
        case .idle: return shortcutConflict ?? "Ready — hold \(settings.hotkey.title)"
        case .recording: return "Listening…"
        case .paused: return "Paused — tap \(settings.hotkey.shortName) to finish"
        case .processing: return "Writing it up…"
        case let .error(message): return message
        }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        menu.addItem(disabled(statusLine))
        if let entry = updater.state.menuEntry {
            menu.addItem(item(entry.title, #selector(updateFromMenu), enabled: entry.enabled))
        }
        menu.addItem(.separator())
        if !Brand.isVoice, let reply = needsYou.reply {
            menu.addItem(disabled(NeedsYou.heading(reply.count)))
            for entry in reply.items.prefix(NeedsYou.menuLimit) {
                let line = item(NeedsYou.menuTitle(entry), #selector(openNeedsYou(_:)))
                line.representedObject = NeedsYou.page(entry)
                line.toolTip = entry.why
                menu.addItem(line)
            }
            let today = item(reply.count > NeedsYou.menuLimit ? "All on Today…" : "Open Today", #selector(openNeedsYou(_:)))
            today.representedObject = NeedsYou.todayPath
            menu.addItem(today)
            menu.addItem(.separator())
        }

        let history = controller.history.records.heard.prefix(10).map(\.text)
        if history.isEmpty {
            menu.addItem(disabled("No dictations yet"))
        } else {
            menu.addItem(disabled("Recent — click to copy"))
            for (index, text) in history.enumerated() {
                let item = NSMenuItem(title: DictationHistory.label(for: text), action: #selector(copyHistory(_:)), keyEquivalent: "")
                item.target = self
                item.tag = index
                item.toolTip = text
                menu.addItem(item)
            }
        }
        menu.addItem(.separator())
        menu.addItem(item("Paste last dictation", #selector(pasteLast), enabled: !history.isEmpty))
        if !Brand.isVoice {
            menu.addItem(screenshotMenuItem(title: "Take screenshot"))
            let timer = screenshotMoreItems()[0]
            timer.title = "Take screenshot in 3 seconds"
            menu.addItem(timer)
        }
        if controller.failed != nil {
            menu.addItem(item("Retry last dictation", #selector(retryLast)))
        }
        if !Brand.isVoice {
            let music = musicMenu.statusItems()
            if !music.isEmpty {
                menu.addItem(.separator())
                for item in music { menu.addItem(item) }
            }
        }

        let modeMenu = NSMenu()
        modeMenu.addItem(disabled("For next dictation (default in Settings)"))
        modeMenu.addItem(.separator())
        for mode in DictationMode.allCases {
            let entry = item(mode.title, #selector(setMode(_:)))
            entry.representedObject = mode.rawValue
            entry.state = controller.effectiveMode == mode ? .on : .off
            modeMenu.addItem(entry)
        }
        let modeTitle: String
        if let active = controller.activeOverrideMode {
            modeTitle = "Mode (now: \(active.title))"
        } else if let next = controller.oneOffMode {
            modeTitle = "Mode (next: \(next.title))"
        } else {
            modeTitle = "Mode"
        }
        let modeItem = NSMenuItem(title: modeTitle, action: nil, keyEquivalent: "")
        modeItem.submenu = modeMenu
        menu.addItem(modeItem)

        let hotkeyMenu = NSMenu()
        for hotkey in Hotkey.allCases {
            let entry = item(hotkey.title, #selector(setHotkey(_:)))
            entry.representedObject = hotkey.rawValue
            entry.state = settings.hotkey == hotkey ? .on : .off
            hotkeyMenu.addItem(entry)
        }
        let hotkeyItem = NSMenuItem(title: "Hotkey", action: nil, keyEquivalent: "")
        hotkeyItem.submenu = hotkeyMenu
        menu.addItem(hotkeyItem)

        menu.addItem(.separator())
        for entry in quickActionItems() { menu.addItem(entry) }
        if !Brand.isVoice, let recipes = recipesItem() { menu.addItem(recipes) }
        menu.addItem(.separator())
        menu.addItem(item("Open \(Brand.name)", #selector(showSuite)))
        menu.addItem(item("Settings…", #selector(openSettings), key: ","))
        menu.addItem(item("Dictate…", #selector(openMainWindow)))
        let login = item("Launch at login", #selector(toggleLaunchAtLogin))
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(login)
        menu.addItem(item("Check permissions…", #selector(showOnboarding)))
        menu.addItem(item("Run setup again…", #selector(runSetupAgain)))
        if ConnectionStore.connection() != nil {
            menu.addItem(item("Disconnect this Mac", #selector(disconnect)))
        }
        menu.addItem(.separator())
        menu.addItem(item("Quit Completely", #selector(quit)))
    }

    private func disabled(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func item(_ title: String, _ action: Selector, enabled: Bool = true, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: enabled ? action : nil, keyEquivalent: key)
        item.target = self
        item.isEnabled = enabled
        return item
    }

    // MARK: Actions

    @objc private func copyHistory(_ sender: NSMenuItem) {
        let entries = controller.history.records.heard.prefix(10).map(\.text)
        guard entries.indices.contains(sender.tag) else { return }
        Inserter.copy(entries[sender.tag])
        controller.showMessage("Copied")
    }

    @objc private func pasteLast() { controller.pasteLast() }

    @objc private func retryLast() { controller.retryLast() }

    @objc private func setMode(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let mode = DictationMode(rawValue: raw) {
            controller.setOneOffMode(mode)
        }
    }

    @objc private func setHotkey(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let hotkey = Hotkey(rawValue: raw) else { return }
        settings.hotkey = hotkey
        monitor.hotkey = hotkey
        monitor.writeOutHotkey = settings.writeOutHotkey
        refreshShortcuts()
    }

    /// The Dictate page, in the suite's window, where the member is already signed in.
    @objc private func openDictatePage() {
        suite.show()
        suite.open(path: "/dictate")
    }

    @objc private func showSuite() { suite.show() }

    /// A Needs you line in the menu bar menu: its page in the window.
    @objc private func openNeedsYou(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        suite.show()
        suite.open(path: path)
    }

    @objc private func toggleLaunchAtLogin() {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
        } catch {
            controller.showMessage("Couldn’t change Launch at login")
        }
    }

    /// Check Permissions…: straight to the permissions, wherever setup stopped (P5).
    @objc func showOnboarding() { onboarding.show(at: .permissions) }

    /// Run setup again: every setup step from the start, changing nothing (docs/PLAN-replay-setup.md).
    @objc func runSetupAgain() { onboarding.replay() }

    /// Meeting reminders and call-notes offers are the only things that show notifications; call
    /// detection runs only on macOS 14.2 and later.
    private var needsNotifications: Bool {
        if settings.meetingReminders { return true }
        if #available(macOS 14.2, *) { return settings.offerCallNotes }
        return false
    }

    /// At every launch, login items too: setup opens at its first unfinished step on a first run,
    /// without a workspace or sign-in, and while any permission is missing (R11, R12;
    /// docs/PLAN-mac-permissions.md P2). A Mac set up before opens straight to its window.
    private func showSetupIfAnythingIsMissing() {
        guard suiteServer != nil else { return }
        OnboardingModel.snapshot(notificationsNeeded: needsNotifications) { [weak self] snapshot in
            guard let self else { return }
            let missing = PermissionCheck.missing(snapshot)
            UserDefaults.standard.set(missing.map(\.rawValue), forKey: "status.missingAtLaunch")
            let state = SetupFlow.State(
                hasWorkspace: self.suiteServer != nil,
                signedIn: self.onboarding.model.isSignedIn(),
                dictateConnected: ConnectionStore.connection() != nil,
                missingPermissions: missing
            )
            if SetupFlow.showAtLaunch(state, hasOnboarded: self.settings.hasOnboarded), !self.onboarding.isVisible {
                // Set up already, only a permission missing: open at Permissions, not at Dictate.
                if state.hasWorkspace, state.signedIn, self.settings.hasOnboarded {
                    self.onboarding.show(at: .permissions)
                } else {
                    self.onboarding.show()
                }
            }
        }
    }

    @objc private func openMainWindow() { openDictateWindow() }

    @objc private func disconnect() {
        guard let connection = ConnectionStore.connection() else { return }
        // A Mac that learnt its workspace from this connection keeps it.
        if settings.suiteServer == nil { settings.suiteServer = connection.server }
        ConnectionStore.delete()
        controller.refreshChoices(newConnection: true)
        refreshShortcuts()
        updateIcon()
        controller.showMessage("Disconnected")
        Task { await DictationClient(server: connection.server, token: connection.token).revokeSelf() }
    }

    @objc private func quit() { NSApp.terminate(nil) }

    // MARK: The Hotsauce menu (docs/PLAN-mac-app-menu.md)

    /// Quit Completely (⌥⌘Q): really quits.
    @objc func quitCompletely() { NSApp.terminate(nil) }

    /// Quit Hotsauce (⌘Q): the windows go, the app keeps running in the menu bar so the dictation
    /// key, reminders and call detection keep working. Never closes over a recording.
    @objc func softQuit() {
        let recording = controller.isRecording || controller.isBusy || suite.isUsingMicrophone
        switch AppMenuLayout.softQuit(recording: recording) {
        case .hideApp:
            break
        case .closeWindows:
            // Put away, not closed: closing would count setup as done and makes the suite's
            // window (which hides itself instead) beep.
            for window in NSApp.windows where window.isVisible && window.styleMask.contains(.titled) {
                window.orderOut(nil)
            }
        }
        // Back to the app the person was in, as a real quit would.
        NSApp.hide(nil)
        let key = "softQuit.explained"
        if !UserDefaults.standard.bool(forKey: key) {
            UserDefaults.standard.set(true, forKey: key)
            controller.showMessage("\(Brand.name) is still running. To quit it, press ⌥⌘Q")
        }
    }

    /// Restart Hotsauce: quits and reopens; not while a recording would be cut off.
    @objc func restartFromMenu() {
        if controller.isRecording || controller.isBusy || suite.isUsingMicrophone {
            controller.showMessage("Finish recording first, then restart")
            return
        }
        relaunch()
    }

    /// Switch Workspace…: the setup window's workspace step.
    @objc func switchWorkspace() { onboarding.showWorkspace() }

    /// The same setters as Settings → This Mac uses.
    @objc func toggleOpenAtLoginFromMenu() {
        mainWindow.model.setLaunchAtLogin(SMAppService.mainApp.status != .enabled)
    }

    var showsMenuBarIcon: Bool { settings.showInMenuBar }

    @objc func toggleShowInMenuBarFromMenu() {
        mainWindow.model.setShowInMenuBar(!settings.showInMenuBar)
    }

    // MARK: Updates

    /// Asks the window's server which Mac app is newest (`/downloads/mac-app.json`). Quietly does
    /// nothing offline or on a server that doesn't say (docs/PLAN-mac-version-and-whats-new.md, M7).
    /// `report` (Check for Updates…) hears what the check found, failures included.
    /// When the app last asked the server, for the check after waking.
    private var lastUpdateCheck: Date?
    /// A pushed check is waiting out the 30 seconds after the last one.
    private var pushedCheckWaiting = false

    private func checkForUpdate(report: (@MainActor (UpdateCheck.Outcome) -> Void)? = nil) {
        lastUpdateCheck = Date()
        guard let server = suiteServer else {
            report?(.noWorkspace)
            return
        }
        guard let installed = AppVersion.current else {
            report?(.unversioned)
            return
        }
        Task { [weak self] in
            var request = URLRequest(url: AppVersion.infoURL(server: server), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  let status = (response as? HTTPURLResponse)?.statusCode else {
                await MainActor.run { report?(.unreachable) }
                return
            }
            guard status == 200 else {
                await MainActor.run { report?(status == 404 ? .notOffered : .unreachable) }
                return
            }
            // An answer that isn't a version leaves a download or a ready update alone.
            guard let latest = AppVersion.latest(fromJSON: data) else {
                await MainActor.run { report?(.unreachable) }
                return
            }
            let update = AppVersion.update(installed: installed, installedBuild: AppVersion.build, latest: latest)
            // Only a check someone asked for says which Hotsauce the workspace runs; the quiet
            // checks every 15 minutes don't need it.
            var running: String?
            if update == nil, report != nil, let healthURL = ServerAddress.healthURL(server: server) {
                let health = URLRequest(url: healthURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
                if let (body, _) = try? await URLSession.shared.data(for: health) {
                    running = AppVersion.serverVersion(healthJSON: body)
                }
            }
            let workspaceVersion = running
            await MainActor.run {
                guard let self else { return }
                self.updater.offer(update, server: server)
                report?(update == nil ? .upToDate(version: installed, build: AppVersion.build, server: workspaceVersion) : .newer(self.updater.state))
            }
        }
    }

    /// A Check for Updates… under way, so the menu item waits for it.
    private var checkingForUpdates = false
    /// The person asked and the update was still downloading: tell them when it's done.
    private var reportWhenUpdateSettles = false

    /// Hotsauce → Check for Updates…: checks now and says what it found.
    @objc func checkForUpdatesNow() {
        guard !checkingForUpdates else { return }
        checkingForUpdates = true
        checkForUpdate { [weak self] outcome in
            guard let self else { return }
            self.checkingForUpdates = false
            if case .newer(.downloading) = outcome { self.reportWhenUpdateSettles = true }
            self.showUpdateCheck(outcome)
        }
    }

    var isCheckingForUpdates: Bool { checkingForUpdates }

    /// One of these alerts is open, so another waits its turn (or isn't needed).
    private var showingUpdateCheck = false

    private func showUpdateCheck(_ outcome: UpdateCheck.Outcome) {
        guard !showingUpdateCheck else { return }
        showingUpdateCheck = true
        defer { showingUpdateCheck = false }
        let message = UpdateCheck.message(outcome)
        // Said once: the Mac notification for this version isn't needed after this.
        if case .newer(.ready(let version)) = outcome { UserDefaults.standard.set(version, forKey: "update.notified") }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = message.title
        alert.informativeText = message.text
        alert.addButton(withTitle: message.button)
        if let cancel = message.cancel { alert.addButton(withTitle: cancel) }
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        switch message.action {
        case .restart: installUpdate()
        case .download: downloadUpdate()
        case .none: break
        }
    }

    /// The menu's update entry: restart into a ready update, else download it.
    @objc private func updateFromMenu() {
        if case .ready = updater.state { installUpdate() } else { downloadUpdate() }
    }

    /// Quits, swaps in the ready build and reopens; not while a recording would be cut off (U9).
    func installUpdate() {
        guard case .ready = updater.state else { return downloadUpdate() }
        if controller.isRecording || controller.isBusy || suite.isUsingMicrophone {
            controller.showMessage("Finish recording first, then restart to update")
            return
        }
        if !updater.installAndRelaunch() { downloadUpdate() }
    }

    /// Downloads the newest build in the browser; the person drags it into Applications.
    @objc private func downloadUpdate() {
        guard let server = suiteServer else { return }
        NSWorkspace.shared.open(AppVersion.downloadURL(server: server))
    }

    /// One notification per version once an update is ready (U10).
    private func updateStateChanged(_ state: UpdateState) {
        // A download the person asked about finished (or fell back to the installer): say so now.
        if reportWhenUpdateSettles {
            switch state {
            case .ready, .available:
                reportWhenUpdateSettles = false
                // After the state change finishes, not inside it, and never over dictation or a
                // recording (an alert would take the focus the text is going to); the
                // notification and the menu bar entry say it then.
                Task { @MainActor [weak self] in
                    guard let self, !self.showingUpdateCheck,
                          !(self.controller.isRecording || self.controller.isBusy || self.suite.isUsingMicrophone) else { return }
                    let now = self.updater.state
                    switch now {
                    case .ready, .available: self.showUpdateCheck(.newer(now))
                    case .none, .downloading: break
                    }
                }
            case .none:
                reportWhenUpdateSettles = false
            case .downloading:
                break
            }
        }
        guard case .ready(let version) = state else { return }
        let key = "update.notified"
        guard UserDefaults.standard.string(forKey: key) != version else { return }
        // Counted as sent only when macOS will show it.
        reminders.authorizationStatus { [weak self] status in
            guard status == .authorized || status == .provisional else { return }
            UserDefaults.standard.set(version, forKey: key)
            self?.reminders.postUpdateReady(version: version)
        }
    }

    // MARK: Connecting

    /// The window's server answered from its new address: remember it, for the window and for
    /// dictation when that was connected to the old one (the same server, so the token still works).
    private func serverMoved(from old: URL, to new: URL) {
        if let connection = ConnectionStore.connection(), connection.server == old {
            ConnectionStore.setConnection(.init(token: connection.token, server: new, account: connection.account))
        }
        if settings.suiteServer == nil || settings.suiteServer == old { settings.suiteServer = new }
        controller.showMessage("\(Brand.name) moved to \(new.host ?? new.absoluteString)")
    }

    @objc private func handleURL(_ event: NSAppleEventDescriptor, reply: NSAppleEventDescriptor) {
        guard let text = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue else { return }
        openAppLink(text)
    }

    /// The sign-in started from the window and waiting for the browser's callback.
    private var browserSignIn: BrowserSignIn?

    /// The Workspace step found a Hotsauce server: the window opens it from now on (R3).
    private func saveWorkspace(_ server: URL) {
        // Another workspace: this Mac hasn't signed in there yet.
        if settings.suiteServer != server {
            settings.appSignedIn = false
            browserSignIn = nil
            signInSheet.cancel()
        }
        settings.suiteServer = server
        if suite.recordingMeetingSession == nil { suite.setServer(server) }
        // A different workspace may offer a different Mac app (M7).
        updater.offer(nil, server: nil)
        checkForUpdate()
        mainWindow.model.reload()
    }

    /// Apple's sign-in window, attached to the app (docs/PLAN-mac-sign-in-window.md).
    private lazy var signInSheet = SignInSheet(anchor: { [weak self] in
        (NSApp.keyWindow?.isVisible == true ? NSApp.keyWindow : nil) ?? self?.suite.signInAnchor
    })

    /// Opens the suite's confirm page in the app's own sign-in window, which hands back a one-time
    /// ticket and closes itself; the member's browser only if that window won't open (M4).
    private func startBrowserSignIn() {
        guard let server = suite.server else {
            onboarding.showWorkspace()
            return
        }
        // Double-click while the sign-in sheet is already open for this workspace: bring it forward
        // instead of cancelling mid-presentation and falling back to the browser.
        if signInSheet.focusIfOpen(for: server) { return }
        let signIn = BrowserSignIn(server: server)
        guard let url = signIn.connectURL(server: server) else { return }
        // The window attaches to the front window: with none on screen (started from a menu, the
        // app in the background), show the suite window first.
        if NSApp.keyWindow?.isVisible != true { suite.show() }
        let opened = signInSheet.start(url: url, server: server, callbackScheme: Brand.urlScheme) { [weak self] ending in
            guard let self else { return }
            // Nowhere to show it after all: fall back to the browser and accept its URL callback.
            if ending.couldNotShow {
                guard signIn.matches(server: self.suite.server) else { return }
                self.browserSignIn = signIn
                NSWorkspace.shared.open(url)
                return
            }
            self.finishSheetSignIn(signIn, callback: ending.callback, closedByMember: ending.closedByMember)
        }
        if !opened {
            // Only arm the external URL-scheme callback handler when falling back to the browser,
            // so an active or cancelled sheet sign-in can never be hijacked via openAppLink.
            browserSignIn = signIn
            NSWorkspace.shared.open(url)
        }
    }

    /// The sign-in window ended: sign the main window in with its ticket, or say it didn't finish.
    private func finishSheetSignIn(_ signIn: BrowserSignIn, callback: URL?, closedByMember: Bool) {
        guard signIn.matches(server: suite.server) else { return }
        switch signIn.sheetOutcome(callback: callback, closedByMember: closedByMember) {
        case let .ticket(ticket):
            if browserSignIn?.state == signIn.state { browserSignIn = nil }
            suite.finishSignIn(ticket: ticket)
        case .closed:
            break
        case .failed:
            controller.showMessage("That sign-in didn’t finish — press Sign in again")
        }
    }

    /// A deep link opens its path in the window; a connect link connects, asking first; a
    /// browser sign-in's callback signs the window in, if this app started that sign-in.
    /// `fromPage`: the in-app window navigated to it. A page (or a frame in it) never starts the
    /// microphone: dictation links count only when macOS hands them over (Shortcuts, a script).
    private func openAppLink(_ text: String, fromPage: Bool = false) {
        // hotsauce://dictate/start and the like (docs/PLAN-dictate-polish.md, R14).
        if let url = URL(string: text), let link = DictateLink.parse(url) {
            if !fromPage { controller.handle(link: link) }
            return
        }
        // hotsauce:// is read like the app's older scheme.
        let text = URL(string: text).map { DictateLink.normalized($0).absoluteString } ?? text
        if let url = URL(string: text), BrowserSignIn.callback(url) != nil {
            guard let pending = browserSignIn,
                  pending.matches(server: suite.server),
                  let ticket = pending.ticket(from: url) else {
                controller.showMessage("That sign-in expired — press Sign in again")
                return
            }
            browserSignIn = nil
            suite.finishSignIn(ticket: ticket)
            return
        }
        // A workspace's setup link fills the Workspace step; Continue still checks it (R4).
        if let url = URL(string: text), let server = SetupLink.server(from: url) {
            onboarding.showWorkspace(address: server)
            return
        }
        if let url = URL(string: text), let path = SuiteRouter.deepLinkPath(url) {
            suite.show()
            suite.open(path: path)
            return
        }
        connect(code: text, fromLink: true) { error in
            guard let error else { return }
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = "Couldn’t connect"
            alert.informativeText = error
            alert.runModal()
        }
    }

    /// A fresh sign-in verifies who owns the account, even on the same workspace.
    private func connectFromSignIn(token: String, server: URL, done: @escaping (String?, String?) -> Void) {
        let previous = ConnectionStore.connection()
        let client = DictationClient(server: server, token: token)
        Task { @MainActor [weak self] in
            let account: String
            do {
                account = try await client.account()
            } catch {
                done(nil, (error as? DictationError)?.errorDescription ?? error.localizedDescription)
                return
            }
            guard let self else { return }
            guard previous == ConnectionStore.connection(), previous == nil || previous?.server == server,
                  self.suite.server == server else {
                await client.revokeSelf()
                done(nil, "The workspace changed. Connect this Mac again.")
                return
            }
            if let previous, previous.account != account {
                let alert = NSAlert()
                alert.messageText = "Connect Dictate as \(account)?"
                alert.informativeText = "This replaces the current Dictate account on this Mac. Pending dictations and retries will be cleared."
                alert.addButton(withTitle: "Connect")
                alert.addButton(withTitle: "Cancel")
                guard alert.runModal() == .alertFirstButtonReturn else {
                    await client.revokeSelf()
                    done(nil, "Dictate account unchanged.")
                    return
                }
            }
            guard previous == ConnectionStore.connection(),
                  ConnectionStore.setConnection(.init(token: token, server: server, account: account)) else {
                await client.revokeSelf()
                done(nil, "Couldn’t save the connection.")
                return
            }
            if let previous, previous.token != token {
                Task { await DictationClient(server: previous.server, token: previous.token).revokeSelf() }
            }
            self.controller.refreshChoices(newConnection: true)
            self.refreshShortcuts()
            if self.settings.suiteServer == nil { self.settings.suiteServer = server }
            self.updateIcon()
            self.onboarding.model.refresh()
            self.controller.showMessage("Dictate connected as \(account)")
            done(account, nil)
        }
    }

    /// Connects with a link or a pasted code. Asks Hotsauce whose token it is first, and asks the
    /// member before using a link (any web page can open one), another server, or replacing a
    /// connection. Calls back with why it didn't connect, or nil when it did.
    private func connect(code: String, fromLink: Bool, done: @escaping (String?) -> Void) {
        let workspace = suiteServer
        guard let link = ConnectLink.parse(code, workspace: workspace) else {
            done("That isn’t a Dictate connection code. Press Connect this Mac on your workspace’s /dictate page to get one.")
            return
        }
        let client = DictationClient(server: link.server, token: link.token)
        Task { @MainActor [weak self] in
            let account: String
            do {
                account = try await client.account()
            } catch {
                done((error as? DictationError)?.errorDescription ?? error.localizedDescription)
                return
            }
            guard let self else { return }
            let previous = ConnectionStore.connection()
            let unfamiliar = link.isUnfamiliar(to: workspace)
            if fromLink || unfamiliar || previous != nil {
                NSApp.activate(ignoringOtherApps: true)
                let alert = NSAlert()
                alert.messageText = "Connect Dictate as \(account)?"
                // One app serves every organization, so the address is what to check.
                var detail = unfamiliar
                    ? "Your dictations will be sent to \(link.server.absoluteString), and the \(Brand.name) window opens it. Only continue if that is your organization’s \(Brand.name)."
                    : "Your dictations will go to \(link.server.host ?? Brand.name) as \(account)."
                if previous != nil { detail += " This replaces the connection this Mac has now." }
                alert.informativeText = detail
                alert.addButton(withTitle: "Connect")
                alert.addButton(withTitle: "Cancel")
                guard alert.runModal() == .alertFirstButtonReturn else {
                    done("Not connected.")
                    return
                }
            }
            guard ConnectionStore.setConnection(.init(token: link.token, server: link.server, account: account)) else {
                done("Couldn’t save the connection.")
                return
            }
            if let previous, previous.token != link.token {
                Task { await DictationClient(server: previous.server, token: previous.token).revokeSelf() }
            }
            self.controller.refreshChoices(newConnection: true)
            self.refreshShortcuts()
            // The window follows the connection unless Settings names another server; remembered,
            // so disconnecting later doesn't leave the window without a workspace.
            if self.settings.suiteServer == nil || self.settings.suiteServer == previous?.server {
                self.settings.suiteServer = link.server
            }
            if self.suite.recordingMeetingSession == nil, let server = self.suiteServer {
                self.suite.setServer(server)
            }
            self.updateIcon()
            self.onboarding.model.refresh()
            self.controller.showMessage("Connected as \(account)")
            done(nil)
        }
    }
}
