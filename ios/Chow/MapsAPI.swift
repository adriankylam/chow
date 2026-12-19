import Foundation
import CoreLocation

// Satchel's Maps calls the iPhone app makes (Google place details, PTV stops and departures,
// air quality, public transport routes with preferences, drive-to-station, live location links).

struct PlaceDetails: Decodable {
    struct Photo: Decodable, Hashable { let name: String; let by: String? }
    struct Review: Decodable, Hashable { let rating: Double?; let when: String?; let by: String?; let text: String }
    let id: String?
    let name: String
    let address: String?
    let lat: Double?
    let lng: Double?
    let type: String?
    let rating: Double?
    let ratings: Int?
    let price: String?
    let openNow: Bool?
    let hours: [String]?
    let phone: String?
    let website: String?
    let google: String?
    let photos: [Photo]?
    let summary: String?
    let reviews: [Review]?
    let offers: [String]?
}

struct FoundPlace: Decodable, Hashable, Identifiable {
    let id: String?
    let name: String
    let address: String?
    let lat: Double?
    let lng: Double?
    let rating: Double?
    let ratings: Int?
    let price: String?
    let openNow: Bool?
    var key: String { id ?? "\(name)\(lat ?? 0)" }
}

struct PtvStop: Decodable, Hashable, Identifiable {
    let id: Int
    let type: Int
    let kind: String
    let name: String
    let suburb: String?
    let lat: Double?
    let lng: Double?
    let meters: Int?
}

struct PtvDeparture: Decodable, Hashable {
    let at: String
    let live: Bool
    let platform: String?
    let line: String?
    let towards: String?
    let minutes: Int?
}

struct AirNow: Decodable { let aqi: Double?; let label: String?; let uv: Double? }

struct LiveShare: Decodable {
    struct Share: Decodable { let token: String?; let expiresAt: Double }
    let share: Share
    let url: String?
}

struct ParkRide: Decodable, Identifiable {
    struct Station: Decodable { let id: Int; let name: String; let lat: Double; let lng: Double }
    let station: Station
    let drive: TransitRoute
    let ride: TransitRoute
    let minutes: Int
    var id: Int { station.id }
}

extension APIClient {
    private func decode<T: Decodable>(_ t: T.Type, _ data: Data) throws -> T { try JSONDecoder().decode(T.self, from: data) }

    /// Google's card for a place Apple found: looked up by name near the point (cached a week
    /// on the server), then its details (cached a day).
    func googleDetails(name: String, at c: CLLocationCoordinate2D) async throws -> PlaceDetails? {
        struct Found: Decodable { let places: [FoundPlace] }
        let found = try decode(Found.self, try await request("GET", "travel/places", query: [URLQueryItem(name: "q", value: name), URLQueryItem(name: "near", value: "\(c.latitude),\(c.longitude)")]))
        guard let first = found.places.first(where: { p in
            guard let lat = p.lat, let lng = p.lng else { return false }
            return CLLocation(latitude: lat, longitude: lng).distance(from: CLLocation(latitude: c.latitude, longitude: c.longitude)) < 250
        }), let id = first.id else { return nil }
        struct One: Decodable { let place: PlaceDetails }
        return try decode(One.self, try await request("GET", "travel/place", query: [URLQueryItem(name: "id", value: id)])).place
    }

    /// Google search with filters (open now, rating, price) around a point.
    func searchFiltered(_ q: String, near c: CLLocationCoordinate2D, open: Bool, minRating: Int, price: [Int]) async throws -> [FoundPlace] {
        struct Found: Decodable { let places: [FoundPlace] }
        var query = [URLQueryItem(name: "q", value: q), URLQueryItem(name: "near", value: "\(c.latitude),\(c.longitude)"), URLQueryItem(name: "rich", value: "1")]
        if open { query.append(URLQueryItem(name: "open", value: "1")) }
        if minRating > 0 { query.append(URLQueryItem(name: "minRating", value: String(minRating))) }
        if !price.isEmpty { query.append(URLQueryItem(name: "price", value: price.map(String.init).joined(separator: ","))) }
        return try decode(Found.self, try await request("GET", "travel/places", query: query)).places
    }

    func photoURL(_ name: String, width: Int = 800) -> URL? {
        var parts = URLComponents(url: link.server.appendingPathComponent("api/app/v1/travel/photo"), resolvingAgainstBaseURL: false)
        parts?.queryItems = [URLQueryItem(name: "name", value: name), URLQueryItem(name: "w", value: String(width))]
        return parts?.url
    }
    /// Pictures need the device token, so they are fetched here rather than by AsyncImage.
    func photo(_ name: String) async throws -> Data {
        try await request("GET", "travel/photo", query: [URLQueryItem(name: "name", value: name), URLQueryItem(name: "w", value: "800")])
    }

    func stopsNear(_ c: CLLocationCoordinate2D) async throws -> [PtvStop] {
        struct Page: Decodable { let stops: [PtvStop] }
        return try decode(Page.self, try await request("GET", "travel/ptv/near", query: [URLQueryItem(name: "at", value: String(format: "%.4f,%.4f", c.latitude, c.longitude))])).stops
    }

    func departures(_ stop: PtvStop) async throws -> [PtvDeparture] {
        struct Page: Decodable { let departures: [PtvDeparture] }
        return try decode(Page.self, try await request("GET", "travel/ptv/departures", query: [URLQueryItem(name: "type", value: String(stop.type)), URLQueryItem(name: "stop", value: String(stop.id))])).departures
    }

    func air(_ c: CLLocationCoordinate2D) async throws -> AirNow {
        try decode(AirNow.self, try await request("GET", "travel/air", query: [URLQueryItem(name: "at", value: String(format: "%.3f,%.3f", c.latitude, c.longitude))]))
    }

    /// Public transport with preferences: prefer "less_walking" / "fewer_transfers", only
    /// ["train", "tram", "bus"]; leave or arrive at a time.
    func transit(from: CLLocationCoordinate2D, to: CLLocationCoordinate2D, prefer: String, only: [String], at: Date?, arrive: Bool) async throws -> [TransitRoute] {
        var q = [URLQueryItem(name: "from", value: "\(from.latitude),\(from.longitude)"), URLQueryItem(name: "to", value: "\(to.latitude),\(to.longitude)"), URLQueryItem(name: "mode", value: "transit")]
        if !prefer.isEmpty { q.append(URLQueryItem(name: "prefer", value: prefer)) }
        if !only.isEmpty { q.append(URLQueryItem(name: "only", value: only.joined(separator: ","))) }
        if let at {
            q.append(URLQueryItem(name: "at", value: ISO8601DateFormatter().string(from: at)))
            if arrive { q.append(URLQueryItem(name: "arrive", value: "1")) }
        }
        return try decode(TransitPage.self, try await request("GET", "travel/route", query: q)).routes
    }

    func parkRide(from: CLLocationCoordinate2D, to: CLLocationCoordinate2D) async throws -> [ParkRide] {
        struct Page: Decodable { let options: [ParkRide] }
        return try decode(Page.self, try await request("GET", "travel/parkride", query: [URLQueryItem(name: "from", value: "\(from.latitude),\(from.longitude)"), URLQueryItem(name: "to", value: "\(to.latitude),\(to.longitude)")])).options
    }

    func startLive(kind: String, minutes: Int, at: CLLocation?, dest: (String, CLLocationCoordinate2D)?, eta: Date?, mode: String) async throws -> LiveShare {
        var b: [String: Any] = ["kind": kind, "minutes": minutes, "mode": mode]
        if let at { b["lat"] = at.coordinate.latitude; b["lng"] = at.coordinate.longitude; b["accuracy"] = at.horizontalAccuracy }
        if let dest { b["dest"] = ["name": dest.0, "lat": dest.1.latitude, "lng": dest.1.longitude] }
        if let eta { b["eta"] = ISO8601DateFormatter().string(from: eta) }
        return try decode(LiveShare.self, try await request("POST", "live", body: b))
    }

    func moveLive(_ token: String, at: CLLocation, eta: Date?) async throws {
        var b: [String: Any] = ["lat": at.coordinate.latitude, "lng": at.coordinate.longitude, "accuracy": at.horizontalAccuracy]
        if at.course >= 0 { b["heading"] = at.course }
        if let eta { b["eta"] = ISO8601DateFormatter().string(from: eta) }
        _ = try await request("PUT", "live/\(token)", body: b)
    }

    func stopLive(_ token: String) async throws { _ = try await request("DELETE", "live/\(token)") }

    /// Google's search along a route (encoded polyline), through Satchel.
    func searchAlong(_ q: String, polyline: String) async throws -> [FoundPlace] {
        struct Found: Decodable { let places: [FoundPlace] }
        return try decode(Found.self, try await request("POST", "travel/places/along", body: ["q": q, "polyline": polyline])).places
    }

    func renamePlace(_ id: String, name: String) async throws { _ = try await request("PUT", "places/\(id)", body: ["name": name]) }
}
