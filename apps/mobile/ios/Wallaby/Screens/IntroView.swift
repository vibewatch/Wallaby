import SwiftUI

/// A short introduction shown once after connecting for the first time.
struct IntroView: View {
    let onDone: () -> Void
    @State private var page = 0
    @ScaledMetric(relativeTo: .largeTitle) private var iconSize: CGFloat = 44

    private let pages: [(icon: String, title: String, body: String)] = [
        ("square.and.arrow.up", "Save from any app", "Share a link to Wallaby to save it. You can add tags, or follow the site’s feed, right from the share sheet."),
        ("arrow.down.circle", "Read anywhere", "Recent articles are kept on the phone. Read, highlight, tag and archive offline; your changes are sent when you’re back online."),
        ("headphones", "Listen", "Any article can be read aloud on the phone, from the Lock Screen or your headphones, even without a connection."),
        ("sparkles", "Ask and get a briefing", "Ask your library a question, with answers that point to the paragraph, and get a daily briefing of your recent saves."),
    ]

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Spacer()
                Button("Skip", action: onDone)
                    .accessibilityIdentifier("intro-skip")
            }
            TabView(selection: $page) {
                ForEach(pages.indices, id: \.self) { index in
                    VStack(spacing: 24) {
                        Image(systemName: pages[index].icon)
                            .font(.system(size: iconSize))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 96, height: 96)
                            .background(Circle().fill(Color.accentColor.opacity(0.15)))
                            .accessibilityHidden(true)
                        Text(pages[index].title)
                            .font(.system(.title, design: .serif).bold())
                            .multilineTextAlignment(.center)
                        Text(pages[index].body)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.horizontal)
                    .tag(index)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .always))
            .indexViewStyle(.page(backgroundDisplayMode: .always))
            Button {
                if page == pages.count - 1 { onDone() } else { withAnimation { page += 1 } }
            } label: {
                Text(page == pages.count - 1 ? "Start reading" : "Next").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .accessibilityIdentifier("intro-next")
        }
        .padding(24)
    }
}
