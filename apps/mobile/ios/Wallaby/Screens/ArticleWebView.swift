import SwiftUI
import WebKit

/// The saved article, as the server sanitized it, in a web view that runs no JavaScript. Links open
/// in Safari. While the article is read aloud, the sentence being spoken is found with the web
/// view's own find-in-page, which marks it and scrolls to it.
struct ArticleWebView: UIViewRepresentable {
    let html: String
    let baseURL: URL?
    let initialProgress: Double
    /// A place that came later (read further on another device); moved to unless the reader has scrolled.
    let jumpTo: Double?
    let follow: String?
    let onProgress: (Double) -> Void
    let onManualScroll: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.dataDetectorTypes = []
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.navigationDelegate = context.coordinator
        web.accessibilityIdentifier = "article"
        context.coordinator.observe(web)
        context.coordinator.load(html, in: web, at: initialProgress)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.html != html { coordinator.load(html, in: web, at: coordinator.progress) }
        if let jumpTo, coordinator.jumped != jumpTo {
            coordinator.jumped = jumpTo
            coordinator.move(web, to: jumpTo)
        }
        if coordinator.followed != follow {
            coordinator.followed = follow
            if let follow {
                let options = WKFindConfiguration()
                options.caseSensitive = true
                options.wraps = true
                web.find(follow, configuration: options) { _ in }
            }
        }
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.offset = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: ArticleWebView
        var html = ""
        var followed: String?
        var progress = 0.0
        var offset: NSKeyValueObservation?
        private var restore: Double?
        var jumped: Double?
        private var loaded = false
        /// Whether the reader has scrolled the article; until then, its place is set again as images load.
        private var scrolled = false
        /// After a jump to a footnote, the place before it, which counts as read until the reader is back near it.
        private var jumpedFrom: Double?
        private var last = 0.0
        private var restoring = false
        /// The place last handed to the screen: scrolling moves it every frame, the screen hears of
        /// it only in steps of half a percent (and at either end), so it isn't redrawn every frame.
        private var reported = -1.0

        init(_ parent: ArticleWebView) { self.parent = parent }

        func load(_ html: String, in web: WKWebView, at progress: Double) {
            self.html = html
            restore = progress > 0 && progress < 0.98 ? progress : nil
            loaded = false
            web.loadHTMLString(html, baseURL: parent.baseURL)
        }

        func observe(_ web: WKWebView) {
            offset = web.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
                guard let self else { return }
                let height = scroll.contentSize.height - scroll.bounds.height
                guard height > 0 else { return }
                let fraction = min(1, max(0, (scroll.contentOffset.y + scroll.adjustedContentInset.top) / height))
                // UIKit moves the scroll view on the main thread, every frame while scrolling: the
                // place is worked out right here, and only a report to the screen waits for the next
                // turn of the main loop (the offset can change while SwiftUI is updating the view).
                let handle = { MainActor.assumeIsolated {
                    // One step of more than a fifth of the article that the reader didn't scroll
                    // themselves is a jump (a footnote link): the place before it counts until they're back.
                    let previous = self.last
                    self.last = fraction
                    if !self.restoring, self.jumpedFrom == nil, abs(fraction - previous) > 0.2 { self.jumpedFrom = self.progress; self.scrolled = true }
                    if let from = self.jumpedFrom {
                        guard abs(fraction - from) <= 0.1 else { return }
                        self.jumpedFrom = nil
                    }
                    self.progress = fraction
                    if abs(fraction - self.reported) >= 0.005 || (fraction != self.reported && (fraction == 0 || fraction == 1)) {
                        self.reported = fraction
                        DispatchQueue.main.async { MainActor.assumeIsolated { self.parent.onProgress(fraction) } }
                    }
                } }
                if Thread.isMainThread { handle() } else { DispatchQueue.main.async(execute: handle) }
            }
            web.scrollView.panGestureRecognizer.addTarget(self, action: #selector(dragged(_:)))
        }

        @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
            if gesture.state == .began { scrolled = true; parent.onManualScroll() }
        }

        /// The system can end the web content process (to free memory); show the article again where
        /// the reader was, instead of a blank page.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            load(html, in: webView, at: progress)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated, let url = action.request.url {
                // A footnote or a heading in the article: move there inside the reader.
                if url.fragment != nil, var page = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                    page.fragment = nil
                    if page.url == parent.baseURL { return .allow }
                }
                if url.scheme == "http" || url.scheme == "https" { await UIApplication.shared.open(url) }
                return .cancel
            }
            // Only the article itself (loadHTMLString, or a fragment move within it). A meta refresh, a
            // form or a script sending the page elsewhere is cancelled; frames inside the article
            // load as they would.
            guard action.navigationType == .other else { return .cancel }
            guard action.targetFrame?.isMainFrame ?? false else { return .allow }
            return isArticle(action.request.url) ? .allow : .cancel
        }

        /// The page loadHTMLString shows: the base address, with or without a fragment.
        private func isArticle(_ url: URL?) -> Bool {
            guard let url else { return true }
            guard let base = parent.baseURL else { return url.absoluteString == "about:blank" }
            guard var page = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
            page.fragment = nil
            return page.url == base
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            guard restore != nil else { return }
            // Images that load late make the article taller: the place is set again until the reader scrolls.
            for delay in [0.25, 0.8, 2.0] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in MainActor.assumeIsolated { self?.place(webView) } }
            }
        }

        func move(_ webView: WKWebView, to fraction: Double) {
            guard !scrolled, fraction > 0, fraction < 0.98 else { return }
            restore = fraction
            if loaded { place(webView) }
        }

        private func place(_ webView: WKWebView) {
            guard !scrolled, let fraction = restore else { return }
            let scroll = webView.scrollView
            let height = scroll.contentSize.height - scroll.bounds.height
            guard height > 0 else { return }
            restoring = true
            last = fraction
            scroll.setContentOffset(CGPoint(x: 0, y: height * fraction - scroll.adjustedContentInset.top), animated: false)
            DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.restoring = false } }
        }
    }
}
