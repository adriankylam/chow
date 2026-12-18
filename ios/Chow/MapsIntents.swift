import AppIntents
import CoreLocation

// Siri and Shortcuts: "Directions home in Satchel", "Where did I park in Satchel",
// "Next departure in Satchel". Directions open the app's Maps tab; the other two just answer.

struct DirectionsHomeIntent: AppIntent {
    static var title: LocalizedStringResource = "Directions home"
    static var description = IntentDescription("Opens Satchel Maps with directions home.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        MapsRouter.shared.action = "home"
        return .result()
    }
}

struct DirectionsWorkIntent: AppIntent {
    static var title: LocalizedStringResource = "Directions to work"
    static var description = IntentDescription("Opens Satchel Maps with directions to work.")
    static var openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        MapsRouter.shared.action = "work"
        return .result()
    }
}

struct WhereParkedIntent: AppIntent {
    static var title: LocalizedStringResource = "Where did I park?"
    static var description = IntentDescription("Says where you parked the car, as saved in Satchel Maps.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let current = ParkedCar.current else { return .result(dialog: "There's no parked car saved in Satchel.") }
        let (car, when) = current
        let place = try? await CLGeocoder().reverseGeocodeLocation(CLLocation(latitude: car.lat, longitude: car.lng)).first
        let street = [place?.subThoroughfare, place?.thoroughfare].compactMap { $0 }.joined(separator: " ")
        let whereText = [street, place?.locality ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
        let since = when.map { " since \($0.formatted(date: .omitted, time: .shortened))" } ?? ""
        return .result(dialog: "Your car is \(whereText.isEmpty ? "where you saved it" : "near \(whereText)")\(since).")
    }
}

struct NextDepartureIntent: AppIntent {
    static var title: LocalizedStringResource = "Next departure"
    static var description = IntentDescription("The next departures from the stop on Satchel's Next departure widget.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let s = SharedBox.load()
        guard let stop = s.stop else { return .result(dialog: "Pin a stop first: open a place in Satchel Maps, then Show stops and departures.") }
        let deps = (try? await SharedAPI.departures(s, stop: stop)) ?? []
        let next = deps.compactMap { d -> String? in
            guard let at = d.date else { return nil }
            let m = Int(at.timeIntervalSinceNow / 60)
            return (m <= 0 ? "now" : "in \(m) minutes") + (d.towards.map { " to \($0)" } ?? "")
        }.prefix(2)
        if next.isEmpty { return .result(dialog: "No departures from \(stop.name) soon.") }
        return .result(dialog: "From \(stop.name): \(next.joined(separator: ", then "))." )
    }
}

struct SatchelShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: DirectionsHomeIntent(), phrases: ["Directions home in \(.applicationName)", "Take me home with \(.applicationName)"],
                    shortTitle: "Directions home", systemImageName: "house.fill")
        AppShortcut(intent: DirectionsWorkIntent(), phrases: ["Directions to work in \(.applicationName)"],
                    shortTitle: "Directions to work", systemImageName: "briefcase.fill")
        AppShortcut(intent: WhereParkedIntent(), phrases: ["Where did I park in \(.applicationName)", "Find my car in \(.applicationName)"],
                    shortTitle: "Where's my car", systemImageName: "car.fill")
        AppShortcut(intent: NextDepartureIntent(), phrases: ["Next departure in \(.applicationName)", "When's my train in \(.applicationName)"],
                    shortTitle: "Next departure", systemImageName: "tram.fill")
    }
}
