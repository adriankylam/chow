import Foundation

/// An error answer from the Worker: { "error": "message", "code": "..." }.
struct APIError: LocalizedError, Decodable {
    let error: String?
    let code: String?
    var status: Int = 0
    var errorDescription: String? { error ?? "Something went wrong (\(status))" }
    enum CodingKeys: String, CodingKey { case error, code }
    init(error: String?, code: String?, status: Int = 0) { self.error = error; self.code = code; self.status = status }
}

/// GET /me: who this is and the households they belong to.
struct Me: Decodable {
    struct User: Decodable {
        let email: String
        let name: String?
        let admin: Bool
        let prefs: Prefs?
    }
    struct Prefs: Decodable {
        let list: String?
        let household: String?
    }
    struct Household: Decodable, Identifiable, Hashable {
        let id: String
        let name: String
        let role: String
        var canCook: Bool { role != "viewer" }
    }
    let user: User
    let households: [Household]
}

/// GET /today: planned meals for the days ahead.
/// Saved places (Maps): lists, plus Home ("_home") and Work ("_work").
struct SavedPlace: Decodable, Identifiable, Hashable {
    let id: String
    let list: String
    let name: String
    let address: String?
    let lat: Double?
    let lng: Double?
    let note: String?
}
struct PlacesPage: Decodable { let places: [SavedPlace] }

/// Transit routes from Satchel (Google Routes): the legs, with line colours.
struct TransitRoute: Decodable, Identifiable {
    struct Step: Decodable, Hashable {
        let mode: String
        let minutes: Int?
        let meters: Int?
        let line: String?
        let color: String?
        let textColor: String?
        let from: String?
        let to: String?
        let fromText: String?
        let headsign: String?
        let stops: Int?
    }
    var id: String { "\(minutes)-\(leaves ?? "")-\(steps.count)" }
    let minutes: Int
    let meters: Int
    let polyline: String?
    let leaves: String?
    let arrives: String?
    let steps: [Step]
}
struct TransitPage: Decodable { let routes: [TransitRoute] }

/// The trips list, just enough for Today's next-trip card.
struct TripsPage: Decodable {
    struct Place: Decodable { let name: String?; let country: String? }
    struct Trip: Decodable, Identifiable {
        let id: String
        let name: String
        let place: Place?
        let start: String?
        let end: String?
        let items: Int?
        let packed: Int?
    }
    let trips: [Trip]
}

struct MealsAhead: Decodable {
    struct Household: Decodable { let id: String; let name: String }
    struct Meal: Decodable, Identifiable, Hashable {
        struct Recipe: Decodable, Hashable {
            let name: String
            let url: String
            let totalMin: Int?
        }
        let day: String          // YYYY-MM-DD in the household's time zone
        let type: String         // breakfast, lunch, dinner, side, snack, dessert, drink
        let title: String
        let note: String?
        let recipe: Recipe?
        var id: String { "\(day)|\(type)|\(title)|\(recipe?.url ?? "")" }

        /// The web route for the recipe ("r/<slug>"), from its link.
        var route: String? {
            guard let url = recipe?.url, let hash = url.range(of: "#/") else { return nil }
            return String(url[hash.upperBound...])
        }
    }
    let household: Household
    let today: String
    let meals: [Meal]

    /// Meals grouped by day, in order; a meal type order that matches the web app.
    struct Day: Identifiable { let day: String; let meals: [Meal]; var id: String { day } }
    var days: [Day] {
        let order = ["breakfast", "lunch", "dinner", "side", "dessert", "snack", "drink"]
        var seen: [String: [Meal]] = [:]
        for m in meals { seen[m.day, default: []].append(m) }
        return seen.keys.sorted().map { d in
            Day(day: d, meals: seen[d]!.sorted { (order.firstIndex(of: $0.type) ?? 9) < (order.firstIndex(of: $1.type) ?? 9) })
        }
    }
}

/// GET /lists: the household's shopping lists.
struct ListsPage: Decodable {
    struct Summary: Decodable, Identifiable, Hashable {
        let id: String
        let name: String
        let open: Int?
        let rev: Int
    }
    let household: String
    let lists: [Summary]
}

/// GET /lists/:id?words=1: one list, each item in words with its aisle.
struct ListPage: Decodable {
    struct Info: Decodable {
        let id: String
        let household: String
        let name: String
        let rev: Int
        let aisles: [String]?
    }
    struct Item: Decodable, Identifiable, Hashable {
        let id: String
        var checked: Bool
        let text: String?
        let note: String?
        let aisle: String?
        let position: Double?
        var words: String { let t = (text ?? "").isEmpty ? (note ?? "") : text!; return t.isEmpty ? "(blank)" : t }
    }
    let list: Info
    var items: [Item]

    /// Open items grouped by aisle, in the list's aisle order, "Other" last; ticked items apart.
    struct Aisle: Identifiable { let aisle: String; let items: [Item]; var id: String { aisle } }
    var sections: [Aisle] {
        let open = items.filter { !$0.checked }
        var groups: [String: [Item]] = [:]
        for i in open { groups[i.aisle ?? "Other", default: []].append(i) }
        let order = list.aisles ?? []
        let names = groups.keys.sorted { a, b in
            let ia = order.firstIndex(of: a) ?? (a == "Other" ? Int.max : Int.max - 1)
            let ib = order.firstIndex(of: b) ?? (b == "Other" ? Int.max : Int.max - 1)
            return ia == ib ? a < b : ia < ib
        }
        return names.map { Aisle(aisle: $0, items: groups[$0]!) }
    }
    var done: [Item] { items.filter(\.checked) }
}

/// Talks to /api/app/v1 with this device's token.
struct APIClient {
    let link: PairLink
    var session: URLSession = .shared

    func request(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil) async throws -> Data {
        var parts = URLComponents(url: link.server.appendingPathComponent("api/app/v1/" + path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { parts.queryItems = query }
        var req = URLRequest(url: parts.url!)
        req.httpMethod = method
        req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("1", forHTTPHeaderField: "X-Chow")
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        req.timeoutInterval = 30
        let (data, res) = try await session.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            var err = (try? JSONDecoder().decode(APIError.self, from: data)) ?? APIError(error: nil, code: nil)
            err.status = status
            throw err
        }
        return data
    }

    func me() async throws -> Me {
        try JSONDecoder().decode(Me.self, from: try await request("GET", "me"))
    }

    func mealsAhead(household: String?, days: Int = 7) async throws -> MealsAhead {
        var q = [URLQueryItem(name: "days", value: String(days))]
        if let household { q.append(URLQueryItem(name: "household", value: household)) }
        return try JSONDecoder().decode(MealsAhead.self, from: try await request("GET", "today", query: q))
    }

    func trips(household: String?) async throws -> TripsPage {
        let q = household.map { [URLQueryItem(name: "household", value: $0)] } ?? []
        return try JSONDecoder().decode(TripsPage.self, from: try await request("GET", "trips", query: q))
    }

    func savedPlaces(household: String?) async throws -> [SavedPlace] {
        let q = household.map { [URLQueryItem(name: "household", value: $0)] } ?? []
        return try JSONDecoder().decode(PlacesPage.self, from: try await request("GET", "places", query: q)).places
    }

    func savePlace(household: String?, list: String, name: String, address: String, lat: Double, lng: Double) async throws {
        var b: [String: Any] = ["list": list, "name": name, "address": address, "lat": lat, "lng": lng]
        if let household { b["household"] = household }
        _ = try await request("POST", "places", body: b)
    }

    func transit(from: (Double, Double), to: (Double, Double)) async throws -> [TransitRoute] {
        let q = [URLQueryItem(name: "from", value: "\(from.0),\(from.1)"), URLQueryItem(name: "to", value: "\(to.0),\(to.1)"), URLQueryItem(name: "mode", value: "transit")]
        return try JSONDecoder().decode(TransitPage.self, from: try await request("GET", "travel/route", query: q)).routes
    }

    func lists(household: String?) async throws -> ListsPage {
        let q = household.map { [URLQueryItem(name: "household", value: $0)] } ?? []
        return try JSONDecoder().decode(ListsPage.self, from: try await request("GET", "lists", query: q))
    }

    func list(_ id: String) async throws -> ListPage {
        try JSONDecoder().decode(ListPage.self, from: try await request("GET", "lists/\(id)", query: [URLQueryItem(name: "words", value: "1")]))
    }

    func listRev(_ id: String) async throws -> Int {
        struct Rev: Decodable { let rev: Int }
        return try JSONDecoder().decode(Rev.self, from: try await request("GET", "lists/\(id)/rev")).rev
    }

    func tick(item: String, checked: Bool) async throws {
        _ = try await request("PUT", "items/\(item)", body: ["checked": checked])
    }

    func addItem(list: String, text: String) async throws {
        _ = try await request("POST", "lists/\(list)/items", body: ["note": text])
    }

    func clearTicked(list: String) async throws {
        _ = try await request("POST", "lists/\(list)/clear", body: [:])
    }
}
