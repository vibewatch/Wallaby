import Foundation
import Observation
import WallabyCore
import WidgetKit

/// A wallaby://connect link waiting for the reader to confirm it: any web page can open one.
struct PendingLink: Identifiable {
    let address: String
    let token: String
    var id: String { address }
    var host: String { URL(string: address)?.host ?? address }

    func message(replacing current: Connection?) -> String {
        var text = "This link connects Wallaby to \(host) with a new API token."
        if let current {
            text += current.baseUrl == address
                ? " It replaces this phone's current token for it."
                : " It replaces your connection to \(URL(string: current.baseUrl)?.host ?? current.baseUrl)."
        }
        return text + " Continue only if you created it in your own Wallaby's settings."
    }
}

/// The connection and its graph for every screen, Now Playing, and background refresh.
@MainActor
@Observable
final class AppModel {
    static let shared = AppModel()

    private(set) var graph: WallabyGraph?
    /// The listening session as it changes; nil while not connected.
    private(set) var listen: ListenState?
    /// Set when the instance rejected the token, for the connect screen to explain.
    var rejectedAddress: String?
    var pendingLink: PendingLink?
    var linkError: String?
    /// An article to open straight away, such as one just saved from the share sheet.
    var requestedEntry: String?

    @ObservationIgnored let settings = AppSettings()
    @ObservationIgnored private var watching: Watching?
    @ObservationIgnored private var watchingWidget: Watching?
    @ObservationIgnored private lazy var nowPlaying = NowPlaying(app: self)

    private init() {
        // UI tests start from a fresh install, whatever an earlier test left in the Keychain.
        if ProcessInfo.processInfo.arguments.contains("-WallabyUITestReset") {
            ConnectionStore.clear()
            UserDefaults.standard.removeObject(forKey: "intro.seen")
        }
        if let stored = ConnectionStore.load() {
            open(Connection(baseUrl: stored.baseUrl, token: stored.token))
        }
    }

    func connect(_ connection: Connection) {
        ConnectionStore.save(StoredConnection(baseUrl: connection.baseUrl, token: connection.token))
        rejectedAddress = nil
        linkError = nil
        open(connection)
    }

    /// Disconnecting forgets the token and everything kept offline.
    func disconnect() {
        // Closed first, so nothing it runs writes into the store while it is deleted.
        let library = graph?.library
        close()
        library?.clear()
        ConnectionStore.clear()
        BackgroundRefresh.cancel()
        Spotlight.clear()
        publishWidget(ListenWidgets.shared.disconnected.toJson())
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
        pendingLink = PendingLink(address: link.address, token: link.token)
    }

    func confirm(_ link: PendingLink) {
        pendingLink = nil
        let candidate = Connection(baseUrl: link.address, token: link.token)
        Task {
            do {
                try await ClientsKt.wallabyApi(connection: candidate).verify()
                connect(candidate)
            } catch {
                linkError = error.localizedDescription
            }
        }
    }

    func becameActive() {
        guard let graph else { return }
        Task {
            _ = try? await graph.library.sync()
            try? await graph.listen.refreshQueue()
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
        watching = graph.watchListen { [weak self] state in
            self?.listen = state
            self?.nowPlaying.update(state)
        }
        nowPlaying.attach()
        watchingWidget = graph.watchWidget { [weak self] widget in self?.publishWidget(widget.toJson()) }
        Task { _ = try? await graph.loadPreferences() }
        BackgroundRefresh.schedule()
    }

    private func rejected(_ connection: Connection) {
        rejectedAddress = connection.baseUrl
        disconnect()
    }

    private func close() {
        watching?.cancel()
        watching = nil
        watchingWidget?.cancel()
        watchingWidget = nil
        nowPlaying.detach()
        graph?.close()
        graph = nil
        listen = nil
    }
}
