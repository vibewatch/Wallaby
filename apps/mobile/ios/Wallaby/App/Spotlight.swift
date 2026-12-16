import CoreSpotlight
import UniformTypeIdentifiers
import WallabyCore

/// Puts the articles kept on the phone, with their text and highlights, in the system's search, and
/// opens the one picked there. Only what is kept offline is indexed, and it all goes on disconnect.
/// Nothing is indexed while App Lock is on: system search would show titles and text without it.
enum Spotlight {
    static let domain = "articles"

    /// Replaces the index with the articles kept now, so evicted ones leave it too.
    static func reindex(_ graph: WallabyGraph) {
        guard !AppSettings().appLock else { return clear() }
        let items = graph.library.searchableArticles().map(item)
        let index = CSSearchableIndex.default()
        index.deleteSearchableItems(withDomainIdentifiers: [domain]) { _ in
            index.indexSearchableItems(items) { _ in }
        }
    }

    static func clear() {
        CSSearchableIndex.default().deleteAllSearchableItems { _ in }
    }

    static func item(_ article: SearchableArticle) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: .text)
        attributes.title = article.title
        attributes.displayName = article.title
        attributes.contentDescription = [article.site, String(article.text.prefix(200))].filter { !$0.isEmpty }.joined(separator: " · ")
        attributes.textContent = ([article.text] + article.highlights).joined(separator: "\n")
        attributes.keywords = article.tags + article.highlights.map { String($0.prefix(80)) }
        let item = CSSearchableItem(uniqueIdentifier: article.id, domainIdentifier: domain, attributeSet: attributes)
        item.expirationDate = .distantFuture
        return item
    }

    /// The article a Spotlight result stands for.
    static func entryId(of activity: NSUserActivity) -> String? {
        guard activity.activityType == CSSearchableItemActionType else { return nil }
        return activity.userInfo?[CSSearchableItemActivityIdentifier] as? String
    }
}
