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
    /// Whether the app went to the background since it was last active. Coming back from only
    /// inactive (Control Center, a notification pulled down, the Face ID prompt) is not a return:
    /// nothing is synced or asked for again then.
    @State private var away = true

    init() {
        // Article pictures (small thumbnails from the instance) are kept on disk, so scrolling back or
        // opening the app again doesn't download them again.
        URLCache.shared = URLCache(memoryCapacity: 20 * 1024 * 1024, diskCapacity: 100 * 1024 * 1024)
        // Background tasks must be registered before launch finishes.
        BackgroundRefresh.register()
        AppDiagnostics.shared.install()
        _ = NetworkCost.shared
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                // With the app lock on, the app switcher shows a cover, not what was being read.
                .overlay { if app.settings.appLock && phase != .active { PrivacyCover() } }
                .onOpenURL { app.handle(url: $0) }
                .onContinueUserActivity(CSSearchableItemActionType) { activity in
                    if let id = Spotlight.entryId(of: activity) { app.requestedEntry = id }
                }
        }
        .onChange(of: phase) { _, now in
            if now == .background { away = true; BackgroundRefresh.schedule(); app.refreshWidget(); app.left(); app.setFollowing(false) }
            if now == .active {
                app.setFollowing(true)
                guard away else { return }
                away = false
                app.returned()
                app.becameActive()
            }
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
            if app.graph != nil && app.locked {
                LockedView()
            } else if app.graph != nil && !introSeen {
                IntroView { introSeen = true }
            } else if let graph = app.graph {
                MainView(graph: graph)
                    .id(ObjectIdentifier(graph))
            } else {
                ConnectView()
            }
        }
        // Not over the lock screen: only the reader may switch this phone to another instance.
        .alert(item: Binding(get: { app.graph != nil && app.locked ? nil : app.pendingLink }, set: { app.pendingLink = $0 })) { link in
            Alert(
                title: Text("Connect to \(link.host)?"),
                message: Text(link.message(replacing: app.graph?.connection)),
                primaryButton: .default(Text("Connect")) { app.confirm(link) },
                secondaryButton: .cancel { app.pendingLink = nil }
            )
        }
    }
}

/// Instead of the library while the app lock waits for Face ID, Touch ID or the passcode.
struct LockedView: View {
    @Environment(AppModel.self) private var app
    @ScaledMetric(relativeTo: .largeTitle) private var lockSize: CGFloat = 44

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.fill").font(.system(size: lockSize)).foregroundStyle(.tint)
            Text("Wallaby is locked").font(.title2.weight(.semibold))
            Text("Unlock with Face ID, Touch ID or your passcode.").foregroundStyle(.secondary)
            Button("Unlock") { app.unlock() }.buttonStyle(.borderedProminent)
        }
        .padding(32)
        .onAppear { app.unlock() }
        .accessibilityIdentifier("locked")
    }
}

/// What the app switcher shows of Wallaby while the app lock is on.
struct PrivacyCover: View {
    @ScaledMetric(relativeTo: .largeTitle) private var lockSize: CGFloat = 44

    var body: some View {
        ZStack {
            Rectangle().fill(.background)
            Image(systemName: "lock.fill").font(.system(size: lockSize)).foregroundStyle(.secondary)
        }
        .ignoresSafeArea()
    }
}
