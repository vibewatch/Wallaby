import Foundation

/// Whether App Lock is on, kept in the App Group so the share extension, which can't read the
/// app's own settings, shows nothing of the library while it is.
enum LockFlag {
    private static var defaults: UserDefaults? { UserDefaults(suiteName: "group.com.vibewatch.wallaby") }

    static var on: Bool {
        get { defaults?.bool(forKey: "lock.on") ?? false }
        set { defaults?.set(newValue, forKey: "lock.on") }
    }
}
