import Foundation
import Security

/// The loyalty cards live only here: one Keychain item per card, synced to Adrian's other
/// Apple devices by iCloud Keychain (end-to-end encrypted), never on Satchel's server. Each
/// item holds the card as the web app's JSON (logo included as a small PNG data URL).
enum CardStore {
    static let service = "com.adrianlam.chow.cards"

    private static func base() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrSynchronizable as String: kSecAttrSynchronizableAny]
    }

    /// Every card, as JSON objects, in the order the person sorted them.
    static func all() -> [[String: Any]] {
        var q = base()
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        q[kSecReturnData as String] = true
        q[kSecReturnAttributes as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        let cards = items.compactMap { item -> [String: Any]? in
            guard let data = item[kSecValueData as String] as? Data else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        return cards.sorted {
            let a = ($0["position"] as? Double) ?? 0, b = ($1["position"] as? Double) ?? 0
            if a != b { return a < b }
            return (($0["name"] as? String) ?? "").localizedCaseInsensitiveCompare(($1["name"] as? String) ?? "") == .orderedAscending
        }
    }

    static func get(_ id: String) -> [String: Any]? {
        var q = base()
        q[kSecAttrAccount as String] = id
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// Adds or replaces a card. Returns false if the Keychain refused it (too big, locked).
    @discardableResult
    static func put(_ card: [String: Any]) -> Bool {
        guard let id = card["id"] as? String, !id.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: card) else { return false }
        var q = base()
        q[kSecAttrAccount as String] = id
        let status = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        q[kSecAttrSynchronizable as String] = kCFBooleanTrue
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        q[kSecAttrLabel as String] = "Satchel card"
        q[kSecValueData as String] = data
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func remove(_ id: String) {
        var q = base()
        q[kSecAttrAccount as String] = id
        SecItemDelete(q as CFDictionary)
    }
}
