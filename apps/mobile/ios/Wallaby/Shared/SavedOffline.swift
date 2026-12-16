import Foundation

/// Links the share extension couldn't send for want of a connection, kept in the App Group until
/// the app hands them to the shared library, which sends them when it can reach the instance.
/// Each link names the connection (instance and account) it was shared to: only that connection
/// receives it, and disconnecting forgets them all.
enum SavedOffline {
    struct Link: Codable, Equatable {
        var url: String
        var tags: [String]
        /// [StoredConnection.owner] when it was shared.
        var owner: String
    }

    private static let group = "group.com.vibewatch.wallaby"
    private static let key = "share.savedOffline"
    private static var defaults: UserDefaults? { UserDefaults(suiteName: group) }

    static func all() -> [Link] {
        guard let data = defaults?.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Link].self, from: data)) ?? []
    }

    /// Keeps [url] for [owner]; saved again before it was sent, it keeps the tags of both.
    static func add(url: String, tags: [String] = [], owner: String) {
        var links = all()
        if let at = links.firstIndex(where: { $0.url == url && $0.owner == owner }) {
            for tag in tags where !links[at].tags.contains(where: { $0.lowercased() == tag.lowercased() }) { links[at].tags.append(tag) }
        } else {
            links.append(Link(url: url, tags: tags, owner: owner))
        }
        defaults?.set(try? JSONEncoder().encode(links), forKey: key)
    }

    /// The kept links, removed from the App Group: the caller now owns them.
    /// Forgets [links], once they are in the app's own queue; links added meanwhile stay.
    static func remove(_ links: [Link]) {
        let left = all().filter { link in !links.contains { $0.url == link.url && $0.owner == link.owner && Set($0.tags) == Set(link.tags) } }
        if left.isEmpty { defaults?.removeObject(forKey: key) } else { defaults?.set(try? JSONEncoder().encode(left), forKey: key) }
    }

    /// Forgets every kept link, for whichever connection: the phone was disconnected.
    static func clear() {
        defaults?.removeObject(forKey: key)
    }

    static func take() -> [Link] {
        let links = all()
        if !links.isEmpty { defaults?.removeObject(forKey: key) }
        return links
    }

    /// A failure that means "no connection", not "the instance said no".
    static func isOffline(_ error: Error) -> Bool {
        guard let failure = error as? URLError else { return false }
        return [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff].contains(failure.code)
    }
}
