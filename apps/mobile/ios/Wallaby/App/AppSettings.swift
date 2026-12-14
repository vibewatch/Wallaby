import Foundation
import WallabyCore

/// Choices kept on this phone: how articles are set, the voice, and what is kept offline.
final class AppSettings {
    private let defaults = UserDefaults.standard

    static let offlineLimits = [100, 250, 500, 1000, 2000]

    var readerStyle: ReaderStyle {
        get {
            let fallback = ClientsKt.defaultReaderStyle()
            return ReaderStyle(
                fontSize: defaults.object(forKey: "reader.fontSize") as? Int32 ?? fallback.fontSize,
                serif: defaults.object(forKey: "reader.serif") as? Bool ?? fallback.serif,
                lineHeight: defaults.object(forKey: "reader.lineHeight") as? Float ?? fallback.lineHeight,
                letterSpacing: defaults.object(forKey: "reader.letterSpacing") as? Float ?? fallback.letterSpacing,
                tint: ClientsKt.readerTint(name: defaults.string(forKey: "reader.tint"))
            )
        }
        set {
            defaults.set(newValue.fontSize, forKey: "reader.fontSize")
            defaults.set(newValue.serif, forKey: "reader.serif")
            defaults.set(newValue.lineHeight, forKey: "reader.lineHeight")
            defaults.set(newValue.letterSpacing, forKey: "reader.letterSpacing")
            defaults.set(newValue.tint.name, forKey: "reader.tint")
        }
    }

    var voice: String? {
        get { defaults.string(forKey: "listen.voice") }
        set { defaults.set(newValue, forKey: "listen.voice") }
    }

    var speed: Float {
        get { defaults.object(forKey: "listen.speed") as? Float ?? 1 }
        set { defaults.set(newValue, forKey: "listen.speed") }
    }

    var offlineEnabled: Bool {
        get { defaults.object(forKey: "offline.enabled") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "offline.enabled") }
    }

    var offlineLimitMb: Int {
        get { defaults.object(forKey: "offline.limitMb") as? Int ?? 500 }
        set { defaults.set(newValue, forKey: "offline.limitMb") }
    }

    var offlineUnread: Int {
        get { defaults.object(forKey: "offline.unread") as? Int ?? 30 }
        set { defaults.set(newValue, forKey: "offline.unread") }
    }

    /// The app lock: Face ID, Touch ID or the passcode to open Wallaby.
    var appLock: Bool {
        get { defaults.bool(forKey: "lock.on") }
        set { defaults.set(newValue, forKey: "lock.on") }
    }

    /// Minutes away before the app lock asks again (0: every time).
    var appLockMinutes: Int {
        get { defaults.integer(forKey: "lock.after") }
        set { defaults.set(newValue, forKey: "lock.after") }
    }

    /// The order chosen for a library view (newest first until one is chosen).
    func order(of view: LibraryView) -> LibraryOrder {
        let name = defaults.string(forKey: "library.order.\(view.name)")
        return LibraryOrder.entries.first { $0.name == name } ?? .newest
    }

    func setOrder(_ order: LibraryOrder, of view: LibraryView) {
        defaults.set(order.name, forKey: "library.order.\(view.name)")
    }

    /// Archive an article once it is read to the end, as listening can (off by default).
    var archiveRead: Bool {
        get { defaults.bool(forKey: "reader.archiveRead") }
        set { defaults.set(newValue, forKey: "reader.archiveRead") }
    }

    /// Whether to offer saving a link the reader copied (on by default).
    var offerCopiedLinks: Bool {
        get { defaults.object(forKey: "copied.offer") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "copied.offer") }
    }

    /// The pasteboard's change count when last looked at, so a copy is offered once.
    var copiedChangeCount: Int {
        get { defaults.integer(forKey: "copied.changeCount") }
        set { defaults.set(newValue, forKey: "copied.changeCount") }
    }

    /// Whether to announce the daily briefing (on by default); the choice is this phone's.
    var briefingNotifications: Bool {
        get { defaults.object(forKey: "briefing.notify") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "briefing.notify") }
    }

    /// The briefing's time (`HH:MM`, on this phone's clock) while it is on, to look for it soon after.
    var briefingTime: String? {
        get { defaults.string(forKey: "briefing.time") }
        set { defaults.set(newValue, forKey: "briefing.time") }
    }

    /// The briefing a notification was already shown for, so each one is announced once.
    var notifiedBriefing: String? {
        get { defaults.string(forKey: "briefing.notified") }
        set { defaults.set(newValue, forKey: "briefing.notified") }
    }
}

/// Where the offline library lives: Application Support, readable after the first unlock (so
/// background refresh can use it), and not backed up, since the instance has it all.
enum OfflineFiles {
    static func directory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var url = base.appendingPathComponent("offline", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return url
    }
}
