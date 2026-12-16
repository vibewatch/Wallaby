import Foundation
import Security

/// The instance address and API token, as the app and its share extension both read them.
struct StoredConnection: Codable, Equatable {
    var baseUrl: String
    var token: String
    /// The id of the account the token is for, learnt when connecting.
    var account: String?

    /// The instance and account, as the shared `Connection.owner` names them.
    var owner: String { account.map { "\(baseUrl)#\($0)" } ?? baseUrl }
}

/// Keeps the connection in the Keychain, in an access group the share extension shares, readable
/// after the first unlock so background refresh works while the phone is locked.
enum ConnectionStore {
    private static let service = "com.vibewatch.wallaby.connection"
    private static let account = "default"

    /// From Info.plist: `$(AppIdentifierPrefix)com.vibewatch.wallaby.shared` once signed.
    private static var accessGroup: String? {
        (Bundle.main.object(forInfoDictionaryKey: "WallabyKeychainGroup") as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    static func load() -> StoredConnection? {
        var result: CFTypeRef?
        let status = run { query in
            var query = query
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            return SecItemCopyMatching(query as CFDictionary, &result)
        }
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(StoredConnection.self, from: data)
    }

    static func save(_ connection: StoredConnection) {
        guard let data = try? JSONEncoder().encode(connection) else { return }
        clear()
        _ = run { query in
            var query = query
            query[kSecValueData as String] = data
            query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            return SecItemAdd(query as CFDictionary, nil)
        }
    }

    static func clear() {
        _ = run { SecItemDelete($0 as CFDictionary) }
    }

    /// Runs [operation] in the shared access group; builds signed without a team (the simulator in
    /// CI) have no entitlement for it, and use the app's own Keychain instead.
    private static func run(_ operation: ([String: Any]) -> OSStatus) -> OSStatus {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if let accessGroup {
            var shared = query
            shared[kSecAttrAccessGroup as String] = accessGroup
            let status = operation(shared)
            if status != errSecMissingEntitlement { return status }
        }
        return operation(query)
    }
}
