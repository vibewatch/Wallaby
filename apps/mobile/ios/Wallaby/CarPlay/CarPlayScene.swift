import CarPlay
import WallabyCore

/// Wallaby in the car: today's briefing, the listen queue and the newest unread articles, by title and
/// site only, as driving apps should. Choosing one plays it through the same session as the lock
/// screen and shows the system's Now Playing screen.
///
/// CarPlay only offers the app once Apple grants the CarPlay audio entitlement
/// (`com.apple.developer.carplay-audio`), which then goes in `project.yml`.
final class CarPlayScene: UIResponder, CPTemplateApplicationSceneDelegate, CPTabBarTemplateDelegate {
    private var interface: CPInterfaceController?
    /// The two lists shown, updated in place, so a refresh neither resets the chosen tab nor rebuilds the tab bar.
    private var lists: (queue: CPListTemplate, unread: CPListTemplate)?
    private var loadedAt = Date.distantPast
    private var loading = false

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
        interface = interfaceController
        let queue = CarPlayLists.queue([]), unread = CarPlayLists.unread([])
        lists = (queue, unread)
        let tabs = CPTabBarTemplate(templates: [queue, unread])
        tabs.delegate = self
        interfaceController.setRootTemplate(tabs, animated: false, completion: nil)
        Task { await reload(tabs) }
    }

    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController) {
        interface = nil
        lists = nil
        loadedAt = .distantPast
    }

    func tabBarTemplate(_ tabBarTemplate: CPTabBarTemplate, didSelect selectedTemplate: CPTemplate) {
        // Switching tabs refreshes the lists at most once a minute, not with every tap.
        guard Date().timeIntervalSince(loadedAt) > 60 else { return }
        Task { await reload(tabBarTemplate) }
    }

    @MainActor
    private func reload(_ tabs: CPTabBarTemplate) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        guard let graph = AppModel.shared.graph else {
            lists = nil
            tabs.updateTemplates([CarPlayLists.notConnected()])
            return
        }
        let briefing = try? await graph.library.latestBriefing()
        let queue = (try? await graph.library.queue()) ?? []
        let unread = (try? await graph.library.entries(view: .unread, query: "", page: 1, tag: nil, site: nil, order: .newest, length: nil).items) ?? []
        var items = CarPlayLists.briefingItems(briefing)
        items += queue.compactMap { item in Track.Companion.shared.of(item: item).map(CarPlayLists.Playable.init) }
        let play: (Track) -> Void = { [weak self] track in
            AppModel.shared.play(track)
            self?.interface?.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
        }
        let queueList = CarPlayLists.queue(items, play: play)
        let unreadList = CarPlayLists.unread(unread.prefix(20).map { CarPlayLists.Playable(Track.Article(entryId: $0.id, title: $0.displayTitle, site: $0.site, imageUrl: nil, resumeParagraph: $0.listenParagraph, queueItemId: nil)) }, play: play)
        if let lists {
            lists.queue.updateSections(queueList.sections)
            lists.unread.updateSections(unreadList.sections)
        } else {
            lists = (queueList, unreadList)
            tabs.updateTemplates([queueList, unreadList])
        }
        loadedAt = Date()
    }
}

/// The car's lists, built from what to play; kept apart from the scene so they can be tested.
enum CarPlayLists {
    struct Playable {
        let track: Track
        init(_ track: Track) { self.track = track }
    }

    static func briefingItems(_ briefing: Briefing?) -> [Playable] {
        guard let briefing, briefing.status == "ready", let artifact = briefing.artifactId else { return [] }
        return [Playable(Track.Overview(artifactId: artifact, title: "Today’s briefing", queueItemId: nil))]
    }

    static func queue(_ items: [Playable], play: @escaping (Track) -> Void = { _ in }) -> CPListTemplate {
        list(title: "Listen queue", image: "headphones", empty: "Your listen queue is empty.", items, play: play)
    }

    static func unread(_ items: [Playable], play: @escaping (Track) -> Void = { _ in }) -> CPListTemplate {
        list(title: "Unread", image: "tray", empty: "Nothing unread.", items, play: play)
    }

    static func notConnected() -> CPListTemplate {
        let template = CPListTemplate(title: "Wallaby", sections: [])
        template.emptyViewTitleVariants = ["Open Wallaby on your iPhone to connect."]
        return template
    }

    private static func list(title: String, image: String, empty: String, _ items: [Playable], play: @escaping (Track) -> Void) -> CPListTemplate {
        let rows = items.map { playable in
            let row = CPListItem(text: playable.track.title, detailText: playable.track.subtitle.isEmpty ? nil : playable.track.subtitle)
            row.handler = { _, completion in
                play(playable.track)
                completion()
            }
            return row
        }
        let template = CPListTemplate(title: title, sections: [CPListSection(items: rows)])
        template.tabImage = UIImage(systemName: image)
        template.emptyViewTitleVariants = [empty]
        return template
    }
}
