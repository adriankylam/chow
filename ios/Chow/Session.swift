import Foundation
import Security

/// What a link code (QR) holds: chow://pair?server=https://chow.example.com&token=cl1_...&name=iPhone
/// The token is made by Collar (the shared people service) when the person links a phone on the web.
struct PairLink: Codable, Equatable {
    let server: URL
    let token: String
    let name: String

    /// Reads a link code. Only https servers are accepted (http only for localhost while testing).
    static func parse(_ text: String) -> PairLink? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: trimmed),
              parts.scheme == "chow", parts.host == "pair" else { return nil }
        let items = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        guard let serverText = items["server"], let server = URL(string: serverText),
              let host = server.host, !host.isEmpty,
              let token = items["token"], token.range(of: #"^cl1_[A-Za-z0-9_-]{20,100}$"#, options: .regularExpression) != nil
        else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard server.scheme == "https" || (server.scheme == "http" && local) else { return nil }
        guard server.path.isEmpty || server.path == "/" else { return nil }
        let name = (items["name"] ?? "").isEmpty ? "iPhone" : items["name"]!
        return PairLink(server: server, token: token, name: name)
    }
}

/// The device link lives in the Keychain (this device only, readable after the first unlock).
enum Keychain {
    static let service = "com.adrianlam.chow.link"

    static func save(_ link: PairLink) {
        guard let data = try? JSONEncoder().encode(link) else { return }
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "device",
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: data,
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    static func load() -> PairLink? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "device",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let link = try? JSONDecoder().decode(PairLink.self, from: data) else { return nil }
        // Chow became Satchel on 18 Dec 2026 and chow.adrianlam.com was retired: move old links
        // to the new address (same server, so the device token still works).
        if link.server.host == "chow.adrianlam.com", let moved = URL(string: "https://satchel.adrianlam.com") {
            let fixed = PairLink(server: moved, token: link.token, name: link.name)
            save(fixed)
            return fixed
        }
        return link
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "device",
        ]
        SecItemDelete(query as CFDictionary)
    }
}

@MainActor
final class Session: ObservableObject {
    @Published private(set) var link: PairLink?
    /// Set when the server says this device was removed, so the pairing screen can say why.
    @Published var notice: String?
    /// A web route ("#/r/<slug>") to open, from a notification or a link.
    @Published var openRoute: String?

    init() {
        link = Keychain.load()
    }

    @discardableResult
    func pair(with text: String) -> Bool {
        guard let parsed = PairLink.parse(text) else { return false }
        Keychain.save(parsed)
        notice = nil
        link = parsed
        return true
    }

    func open(url: URL) {
        if url.host == "pair" { pair(with: url.absoluteString) }
    }

    /// Forgets the link on this device. Recipes stay on the server; the copies here are cleared.
    func signOut(reason: String? = nil) {
        Keychain.delete()
        SharedBox.clear()
        WebHost.shared.reset()
        notice = reason
        link = nil
    }
}
