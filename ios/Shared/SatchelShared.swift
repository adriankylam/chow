import Foundation
import Security
import CoreLocation
#if canImport(ActivityKit)
import ActivityKit
#endif

// Shared by the app and its widgets (Home Screen widgets and the navigation Live Activity):
// what the widgets need, kept in a Keychain group both can read. The app writes it; the
// widgets only read.

struct SharedPoint: Codable, Hashable {
    var name: String
    var lat: Double
    var lng: Double
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lng) }
}

/// A PTV stop pinned for the "Next departure" widget.
struct SharedStop: Codable, Hashable {
    var id: Int
    var type: Int
    var name: String
}

struct SharedState: Codable {
    var server: URL?
    var token: String?
    var home: SharedPoint?
    var work: SharedPoint?
    var stop: SharedStop?
    var parked: SharedPoint?
    var parkedAt: Date?
    var here: SharedPoint?
}

enum SharedBox {
    static let service = "com.adrianlam.chow.shared"

    /// "<team id>.com.adrianlam.chow.shared", worked out from where this target's own items go.
    static let group: String? = {
        let probe: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.adrianlam.chow.probe",
            kSecAttrAccount as String: "probe",
            kSecReturnAttributes as String: true,
        ]
        var out: AnyObject?
        var status = SecItemCopyMatching(probe as CFDictionary, &out)
        if status == errSecItemNotFound {
            var add = probe
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(add as CFDictionary, &out)
        }
        guard status == errSecSuccess, let attrs = out as? [String: Any],
              let own = attrs[kSecAttrAccessGroup as String] as? String,
              let dot = own.firstIndex(of: "."), own.distance(from: own.startIndex, to: dot) == 10 else { return nil }
        return String(own[..<dot]) + ".com.adrianlam.chow.shared"
    }()

    private static func base() -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "state"]
        if let group { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    static func load() -> SharedState {
        var q = base()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let s = try? JSONDecoder().decode(SharedState.self, from: data) else { return SharedState() }
        return s
    }

    /// Changes the shared state (app only).
    static func update(_ change: (inout SharedState) -> Void) {
        var s = load()
        change(&s)
        guard let data = try? JSONEncoder().encode(s) else { return }
        let q = base()
        let status = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var add = q
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    static func clear() { SecItemDelete(base() as CFDictionary) }
}

/// One departure from Satchel's PTV proxy.
struct SharedDeparture: Decodable, Hashable {
    let at: String
    let live: Bool
    let platform: String?
    let line: String?
    let towards: String?
    var date: Date? { ISO8601DateFormatter().date(from: at) }
}

/// The few calls the widgets make, with the app's device token.
enum SharedAPI {
    static func departures(_ s: SharedState, stop: SharedStop) async throws -> [SharedDeparture] {
        guard let server = s.server, let token = s.token else { throw URLError(.userAuthenticationRequired) }
        var parts = URLComponents(url: server.appendingPathComponent("api/app/v1/travel/ptv/departures"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [URLQueryItem(name: "type", value: String(stop.type)), URLQueryItem(name: "stop", value: String(stop.id))]
        var req = URLRequest(url: parts.url!)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("1", forHTTPHeaderField: "X-Chow")
        req.timeoutInterval = 20
        let (data, res) = try await URLSession.shared.data(for: req)
        guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        struct Page: Decodable { let departures: [SharedDeparture] }
        return try JSONDecoder().decode(Page.self, from: data).departures
    }
}

#if canImport(ActivityKit)
/// The navigation Live Activity (Lock Screen and Dynamic Island): the next turn and arrival time.
struct NavActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var instruction: String
        var metres: Double
        var arrival: Date
        var symbol: String
    }
    var destination: String
    var mode: String
}
#endif
