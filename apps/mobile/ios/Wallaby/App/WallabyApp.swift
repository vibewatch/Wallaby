import CoreSpotlight
import SwiftUI
import UserNotifications
import WallabyCore

/// Opens today's briefing from its notification.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.notification.request.content.userInfo["briefing"] as? Bool == true else { return }
        await MainActor.run { AppModel.shared.playBriefing() }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }
}

@main
struct WallabyApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var app = AppModel.shared
    @Environment(\.scenePhase) private var phase

    init() {
        // Background tasks must be registered before launch finishes.
        BackgroundRefresh.register()
        _ = NetworkCost.shared
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .onOpenURL { app.handle(url: $0) }
                .onContinueUserActivity(CSSearchableItemActionType) { activity in
                    if let id = Spotlight.entryId(of: activity) { app.requestedEntry = id }
                }
        }
        .onChange(of: phase) { _, now in
            if now == .background { BackgroundRefresh.schedule(); app.refreshWidget() }
            if now == .active { app.becameActive() }
        }
    }
}

/// The connect screen until there is a connection, then the library and everything opened from it.
struct RootView: View {
    @Environment(AppModel.self) private var app
    /// The introduction shows once, after connecting for the first time.
    @AppStorage("intro.seen") private var introSeen = false

    var body: some View {
        @Bindable var app = app
        Group {
            if app.graph != nil && !introSeen {
                IntroView { introSeen = true }
            } else if let graph = app.graph {
                MainView(graph: graph)
                    .id(ObjectIdentifier(graph))
            } else {
                ConnectView()
            }
        }
        .alert(item: $app.pendingLink) { link in
            Alert(
                title: Text("Connect to \(link.host)?"),
                message: Text(link.message(replacing: app.graph?.connection)),
                primaryButton: .default(Text("Connect")) { app.confirm(link) },
                secondaryButton: .cancel { app.pendingLink = nil }
            )
        }
    }
}
