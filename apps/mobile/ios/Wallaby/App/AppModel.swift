import Foundation
import LocalAuthentication
import Observation
import UIKit
import WallabyCore
import WebKit
import WidgetKit

/// A wallaby://connect link waiting for the reader to confirm it: any web page can open one.
struct PendingLink: Identifiable {
    let address: String
    let token: String
    /// The token's account, looked up only when the link is for the instance already connected (no
    /// request goes to another host before the reader agrees).
    var account: Account?
    var id: String { address }
    var host: String { URL(string: address)?.host ?? address }

    func message(replacing current: Connection?) -> String {
        var text = "This link connects Wallaby to \(host) with a new API token."
        if let current {
            if current.baseUrl != address {
                text += " It replaces your connection to \(URL(string: current.baseUrl)?.host ?? current.baseUrl)."
            } else if let account, account.id != current.account {
                text += " It is for another account on it, \(account.username): what this phone keeps for your account is set aside, and changes not yet sent wait for your account."
            } else {
                text += " It replaces this phone's current token for it."
            }
        }
        return text + " Continue only if you created it in your own Wallaby's settings."
    }
}

/// The word being spoken, apart from [AppModel.listen]: only the views that highlight it read it,
/// so the rest of the app isn't drawn again for every word.
@MainActor
@Observable
final class Spoken {
    fileprivate(set) var word: KotlinIntRange?
}

/// The connection and its graph for every screen, Now Playing, and background refresh.
@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    private(set) var graph: WallabyGraph?
    /// The listening session as it changes (by paragraph and sentence); nil while not connected.
    private(set) var listen: ListenState?
    /// The article being listened to, apart from [listen]: it changes only when another article
    /// starts or listening stops, so a reader showing some other article isn't drawn again for
    /// every sentence.
    private(set) var listeningEntry: String?
    /// The word being spoken, for the views that highlight it.
    let spoken = Spoken()
    /// Set when the instance rejected the token, for the connect screen to explain.
    var rejectedAddress: String?
    var pendingLink: PendingLink?
    var linkError: String?
    /// An article to open straight away, such as one just saved from the share sheet.
    var requestedEntry: String?
    /// The library list on screen, for the reader to go on to the next article in it.
    var libraryModel: LibraryModel?
    /// The book passage form, asked for from Shortcuts or Siri.
    var requestedPassage = false
    /// A link was just copied: the library offers to save it.
    var copiedLinkOffered = false
    /// The app lock is waiting for Face ID, Touch ID or the passcode: the library is hidden.
    var locked = false
    @ObservationIgnored private var unlocking = false
    @ObservationIgnored lazy var lock: AppLock = {
        let lock = AppLock(now: { KotlinLong(value: Int64(Date().timeIntervalSince1970 * 1000)) }, enabled: settings.appLock, afterMinutes: Int32(settings.appLockMinutes))
        locked = lock.locked
        return lock
    }()

    @ObservationIgnored let settings = AppSettings()
    @ObservationIgnored private var watching: Watching?
    @ObservationIgnored private var watchingWidget: Watching?
    @ObservationIgnored private var watchingWord: Watching?
    /// Whether the app is in front, so the voice can follow each word for the highlight.
    @ObservationIgnored private var following = true
    /// How many views showing the spoken word are on screen: with none (the library under the mini
    /// player), the voice doesn't follow each word either.
    @ObservationIgnored private var showingWords = 0
    /// When the listen queue was last fetched on coming back to the app: at most every few minutes,
    /// as the queue screen fetches it again when opened.
    @ObservationIgnored private var queueRefreshed: Date?
    @ObservationIgnored private lazy var nowPlaying = NowPlaying(app: self)
    @ObservationIgnored private lazy var liveListening = LiveListening()

    private init() {
        // UI tests start from a fresh install, whatever an earlier test left in the Keychain.
        if ProcessInfo.processInfo.arguments.contains("-WallabyUITestReset") {
            ConnectionStore.clear()
            UserDefaults.standard.removeObject(forKey: "intro.seen")
        }
        if let stored = ConnectionStore.load() {
            open(Connection(baseUrl: stored.baseUrl, token: stored.token, account: stored.account))
        }
    }

    func connect(_ connection: Connection) {
        // Another instance or another account on it (a connect link): what this phone keeps, and
        // changes not yet sent, belong to the one before. They are parked for it (sent if the phone
        // connects to it again), so the new one never receives them.
        if let previous = graph, previous.connection.owner != connection.owner {
            let library = previous.library
            close()
            library.clearKeepingChanges()
            Spotlight.clear()
            forgetCachedPages()
        }
        ConnectionStore.save(StoredConnection(baseUrl: connection.baseUrl, token: connection.token, account: connection.account))
        rejectedAddress = nil
        linkError = nil
        open(connection)
    }

    /// Disconnecting forgets the token and everything kept offline. When the instance refused the
    /// token (`keepChanges`), changes made offline stay and are sent once the phone connects to that
    /// instance again.
    func disconnect(keepChanges: Bool = false) {
        // Closed first, so nothing it runs writes into the store while it is deleted.
        let library = graph?.library
        close()
        if keepChanges { library?.clearKeepingChanges() } else { library?.clear() }
        ConnectionStore.clear()
        SavedOffline.clear()
        BackgroundRefresh.cancel()
        Spotlight.clear()
        forgetCachedPages()
        publishWidget(ListenWidgets.shared.disconnected.toJson())
    }

    /// Pictures and pages the last connection fetched (thumbnails, article images, cookies a page
    /// set) don't outlive it.
    private func forgetCachedPages() {
        Thumbnails.clear()
        URLCache.shared.removeAllCachedResponses()
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
    }

    /// The widget's button: pauses, resumes, or starts what is up next.
    func toggleFromWidget() {
        graph?.widgetFeed.toggle()
    }

    /// Brings the widget up to date after the kept queue or briefing changed.
    func refreshWidget() {
        graph?.widgetFeed.refresh()
    }

    private func publishWidget(_ json: String) {
        if WidgetShared.save(json: json) { WidgetCenter.shared.reloadTimelines(ofKind: WidgetShared.kind) }
    }

    func handle(url: URL) {
        if url.scheme == "wallaby", url.host == "open", let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "entry" })?.value {
            requestedEntry = id
            return
        }
        guard let link = try? AddressesKt.connectionLink(link: url.absoluteString) else { return }
        let pending = PendingLink(address: link.address, token: link.token, account: nil)
        // For the instance already connected, the dialog says when the token is another account's.
        guard graph?.connection.baseUrl == pending.address else {
            pendingLink = pending
            return
        }
        Task {
            var looked = pending
            looked.account = try? await ClientsKt.wallabyApi(connection: Connection(baseUrl: pending.address, token: pending.token, account: nil)).verify()
            pendingLink = looked
        }
    }

    func confirm(_ link: PendingLink) {
        pendingLink = nil
        let candidate = Connection(baseUrl: link.address, token: link.token, account: nil)
        Task {
            do {
                let account = try await ClientsKt.wallabyApi(connection: candidate).verify()
                connect(Connection(baseUrl: candidate.baseUrl, token: candidate.token, account: account.id))
            } catch {
                linkError = error.localizedDescription
            }
        }
    }

    /// Back in the app: locks if it was away long enough, and asks to unlock.
    func returned() {
        locked = lock.returned()
        if locked { unlock() }
    }

    func left() {
        lock.left()
    }

    /// In front or not: with no screen showing the words, the voice stops following each one, so
    /// listening with the phone locked wakes it only now and then.
    func setFollowing(_ on: Bool) {
        following = on
        applyFollowing()
    }

    /// A view showing the spoken word appeared ([shown]) or went away.
    func wordsShown(_ shown: Bool) {
        showingWords = max(0, showingWords + (shown ? 1 : -1))
        applyFollowing()
    }

    private var followsWords: Bool { following && showingWords > 0 }

    private func applyFollowing() {
        let on = followsWords
        graph?.setFollowing(on: on)
        if !on { spoken.word = nil }
    }

    /// Asks for Face ID, Touch ID or the passcode; the library shows once it is given.
    func unlock() {
        guard locked, graph != nil, !unlocking else { return }
        unlocking = true
        LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Wallaby") { success, _ in
            Task { @MainActor in
                self.unlocking = false
                if success {
                    self.lock.unlocked()
                    self.locked = false
                }
            }
        }
    }

    /// Whether this phone can lock the app: it needs a passcode.
    var canLock: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

    func setLock(_ on: Bool, minutes: Int) {
        settings.appLock = on
        settings.appLockMinutes = minutes
        lock.set(on: on, minutes: Int32(minutes))
        locked = lock.locked
        // Locked, the articles leave system search; unlocked again, the next refresh puts them back.
        if on { Spotlight.clear() } else if let graph { Spotlight.reindex(graph) }
    }

    func becameActive() {
        guard let graph else { return }
        Task {
            await handOverSavedOffline()
            _ = try? await graph.library.sync()
            // Back from another app (a link shared from Safari, articles archived on the web): the
            // list and the articles kept offline catch up.
            libraryModel?.resumed()
            try? await graph.library.refreshKept()
            if let last = queueRefreshed, Date().timeIntervalSince(last) < 5 * 60 { return }
            queueRefreshed = Date()
            try? await graph.listen.refreshQueue()
        }
        lookForCopiedLink()
    }

    /// Links the share extension kept for want of a connection join the shared library's offline
    /// changes, which the next sync sends (and reports, if the instance refuses one). They leave the
    /// App Group only once queued, so none is lost if the app stops halfway.
    @MainActor
    func handOverSavedOffline() async {
        guard let graph else { return }
        // Only links shared to this connection: one shared to another account stays for it.
        let owner = graph.connection.owner
        let links = SavedOffline.all().filter { $0.owner == owner }
        guard !links.isEmpty else { return }
        for link in links { graph.library.keepToSave(url: link.url, tags: link.tags) }
        SavedOffline.remove(links)
    }

    /// Something new was copied that looks like a link: offer to save it. Only the pattern is checked,
    /// which doesn't read the pasteboard or ask the reader; the link itself comes through a paste button.
    private func lookForCopiedLink() {
        let pasteboard = UIPasteboard.general
        guard settings.offerCopiedLinks, pasteboard.changeCount != settings.copiedChangeCount else { return }
        settings.copiedChangeCount = pasteboard.changeCount
        guard pasteboard.hasURLs || pasteboard.hasStrings else { return }
        pasteboard.detectPatterns(for: [\.probableWebURL]) { [weak self] result in
            guard case let .success(found) = result, found.contains(\UIPasteboard.DetectedValues.probableWebURL) else { return }
            Task { @MainActor in self?.copiedLinkOffered = true }
        }
    }

    /// Saves the link from the paste button; what to tell the reader.
    @MainActor
    func saveCopied(_ urls: [URL]) async -> String {
        copiedLinkOffered = false
        guard let graph, let url = urls.first(where: { $0.scheme == "https" || $0.scheme == "http" }) else { return "There's no link to save." }
        do {
            guard let saved = try await graph.library.save(url: url.absoluteString, tags: []) else { return "Saved on this phone: it goes to your library when you're back online." }
            return saved.created ? "Saved “\(saved.entry.displayTitle)”." : "Already in your library."
        } catch {
            return error.message
        }
    }

    func voiceChanged(_ voice: NarrationVoice) {
        graph?.narrator.setVoice(voice: voice)
        // One voice per language, saved together ("af_heart,zf_001").
        settings.voice = graph?.narrator.state.voicePreference ?? voice.id
    }

    func speedChanged(_ speed: Float) {
        graph?.narrator.setSpeed(speed: speed)
        settings.speed = speed
    }

    private func open(_ connection: Connection) {
        close()
        Thumbnails.instanceHost = URL(string: connection.baseUrl)?.host?.lowercased()
        let graph = WallabyGraph(
            connection: connection,
            storeDirectory: OfflineFiles.directory().path,
            limitBytes: Int64(settings.offlineLimitMb) * 1024 * 1024,
            loadEngine: VoiceModel.loader(),
            voice: settings.voice,
            speed: settings.speed,
            onRejected: { [weak self] in self?.rejected(connection) }
        )
        self.graph = graph
        graph.setFollowing(on: followsWords)
        watching = graph.watchListen { [weak self] state in
            guard let self else { return }
            self.listen = state
            let entry: String? = state.active ? (state.track as? Track.Article)?.entryId : nil
            if self.listeningEntry != entry { self.listeningEntry = entry }
            self.nowPlaying.update(state)
            self.liveListening.update(state)
        }
        watchingWord = graph.watchWord { [weak self] word in self?.spoken.word = word }
        nowPlaying.attach()
        watchingWidget = graph.watchWidget { [weak self] widget in self?.publishWidget(widget.toJson()) }
        Task { _ = try? await graph.loadPreferences() }
        BackgroundRefresh.schedule()
    }

    private func rejected(_ connection: Connection) {
        rejectedAddress = connection.baseUrl
        disconnect(keepChanges: true)
    }

    private func close() {
        watching?.cancel()
        watching = nil
        watchingWidget?.cancel()
        watchingWidget = nil
        watchingWord?.cancel()
        watchingWord = nil
        spoken.word = nil
        nowPlaying.detach()
        liveListening.end()
        graph?.close()
        graph = nil
        listen = nil
        listeningEntry = nil
        queueRefreshed = nil
    }
}
