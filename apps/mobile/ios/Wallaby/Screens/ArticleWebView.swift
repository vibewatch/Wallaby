import SwiftUI
import WebKit

/// The saved article, as the server sanitized it, in a web view that runs no JavaScript. Links open
/// in Safari. While the article is read aloud, the sentence being spoken is found with the web
/// view's own find-in-page, which marks it and scrolls to it.
struct ArticleWebView: UIViewRepresentable {
    let html: String
    let baseURL: URL?
    let initialProgress: Double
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

        init(_ parent: ArticleWebView) { self.parent = parent }

        func load(_ html: String, in web: WKWebView, at progress: Double) {
            self.html = html
            restore = progress > 0 && progress < 0.98 ? progress : nil
            web.loadHTMLString(html, baseURL: parent.baseURL)
        }

        func observe(_ web: WKWebView) {
            offset = web.scrollView.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
                guard let self else { return }
                let height = scroll.contentSize.height - scroll.bounds.height
                guard height > 0 else { return }
                let fraction = min(1, max(0, (scroll.contentOffset.y + scroll.adjustedContentInset.top) / height))
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        self.progress = fraction
                        self.parent.onProgress(fraction)
                    }
                }
            }
            web.scrollView.panGestureRecognizer.addTarget(self, action: #selector(dragged(_:)))
        }

        @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
            if gesture.state == .began { parent.onManualScroll() }
        }

        /// The system can end the web content process (to free memory); show the article again where
        /// the reader was, instead of a blank page.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            load(html, in: webView, at: progress)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated, let url = action.request.url {
                if url.scheme == "http" || url.scheme == "https" { await UIApplication.shared.open(url) }
                return .cancel
            }
            return action.navigationType == .other ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let restore else { return }
            self.restore = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                let scroll = webView.scrollView
                let height = scroll.contentSize.height - scroll.bounds.height
                if height > 0 { scroll.setContentOffset(CGPoint(x: 0, y: height * restore - scroll.adjustedContentInset.top), animated: false) }
            }
        }
    }
}
