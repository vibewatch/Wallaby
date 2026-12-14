import SwiftUI
import WallabyCore

extension Error {
    /// The API's error behind a failed call, with its code such as `plan_required`.
    var wallaby: WallabyException? { (self as NSError).userInfo["KotlinException"] as? WallabyException }
    var message: String { wallaby?.message ?? localizedDescription }
}

extension Entry {
    var site: String { (domain ?? URL(string: url)?.host ?? "").replacingOccurrences(of: "www.", with: "") }
    var readingLabel: String? { ModelsKt.readingTimeLabel(minutes: readingTime) }
}

extension KotlinIntRange {
    var nsRange: NSRange { NSRange(location: Int(first), length: max(0, Int(last) - Int(first) + 1)) }
}

/// The site's first letter, where an article has no picture.
struct SiteMark: View {
    let site: String
    var body: some View {
        Text(String(site.first ?? "W").uppercased())
            .font(.caption.bold())
            .foregroundStyle(.white)
            .frame(width: 20, height: 20)
            .background(Circle().fill(Color.accentColor))
            .accessibilityHidden(true)
    }
}

struct EmptyStateView: View {
    let icon: String
    let title: String
    let message: String
    var action: String?
    var onAction: (() -> Void)?

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            Text(message)
        } actions: {
            if let action, let onAction { Button(action, action: onAction).buttonStyle(.borderedProminent) }
        }
    }
}

func openInBrowser(_ address: String) {
    guard let url = URL(string: address) else { return }
    UIApplication.shared.open(url)
}
