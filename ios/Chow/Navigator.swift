import SwiftUI
import MapKit
import CoreLocation
import AVFoundation
import ActivityKit
import WidgetKit

/// Turn-by-turn: follows where you are along the route's steps, speaks each turn, finds a new
/// route when you leave it, and keeps the Lock Screen / Dynamic Island Live Activity up to date.
@MainActor
final class Navigator: ObservableObject {
    @Published private(set) var active = false
    @Published private(set) var instruction = ""
    @Published private(set) var metres: CLLocationDistance = 0
    @Published private(set) var symbol = "arrow.up"
    @Published private(set) var arrival = Date()
    @Published private(set) var remaining: CLLocationDistance = 0
    @Published var voice = UserDefaults.standard.object(forKey: "maps.voice") as? Bool ?? true {
        didSet { UserDefaults.standard.set(voice, forKey: "maps.voice") }
    }
    @Published private(set) var arrived = false

    private(set) var mode = "drive"
    private(set) var destination: Place?
    private var stops: [Place] = []
    private var steps: [MKRoute.Step] = []
    private var stepIndex = 0
    private var spoken: Set<String> = []
    private var offRoute = 0
    private var rerouting = false
    private var line: [CLLocation] = []
    private var lastActivity = Date.distantPast
    private let speech = AVSpeechSynthesizer()
    private var activity: Activity<NavActivityAttributes>?
    /// Asked for a new route from here through the stops still ahead.
    var reroute: (@MainActor (CLLocation, [Place]) async -> [MKRoute])?

    func start(legs: [MKRoute], stops: [Place], mode: String) {
        guard !legs.isEmpty else { return }
        self.mode = mode
        self.stops = stops
        destination = stops.last
        load(legs)
        active = true
        arrived = false
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        say(steps.first.map { "Starting. \($0.instructions)" } ?? "Starting.")
        startActivity()
    }

    func stop() {
        active = false
        steps = []; line = []
        speech.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        let a = activity
        activity = nil
        Task { await a?.end(nil, dismissalPolicy: .immediate) }
    }

    private func load(_ legs: [MKRoute]) {
        steps = legs.flatMap { $0.steps }.filter { !$0.instructions.isEmpty }
        stepIndex = 0
        spoken = []
        line = legs.flatMap { coords($0.polyline) }.map { CLLocation(latitude: $0.latitude, longitude: $0.longitude) }
        remaining = legs.reduce(0.0) { $0 + $1.distance }
        arrival = Date().addingTimeInterval(legs.reduce(0.0) { $0 + $1.expectedTravelTime })
        show()
    }

    /// Each new position: which step is next, how far to it, spoken prompts, rerouting.
    func update(_ here: CLLocation) {
        guard active, !steps.isEmpty else { return }
        // Off the route by more than 60 m twice in a row: a new route (car and walking only).
        let off = line.isEmpty ? 0 : line.lazy.map { $0.distance(from: here) }.min() ?? 0
        if off > max(60, here.horizontalAccuracy * 1.5) { offRoute += 1 } else { offRoute = 0 }
        if offRoute >= 2, !rerouting, let reroute {
            rerouting = true
            offRoute = 0
            say("Finding a new route.")
            let ahead = stops.filter { s in here.distance(from: CLLocation(latitude: s.coordinate.latitude, longitude: s.coordinate.longitude)) > 50 }
            Task {
                let legs = await reroute(here, ahead.isEmpty ? Array(stops.suffix(1)) : ahead)
                if !legs.isEmpty { self.load(legs) }
                self.rerouting = false
            }
            return
        }
        // The next step is the first one whose start is ahead of us; a step's instruction applies
        // where it starts.
        while stepIndex + 1 < steps.count, start(of: steps[stepIndex]).distance(from: here) < 20 || passed(stepIndex, here) { stepIndex += 1 }
        let next = steps[stepIndex]
        metres = start(of: next).distance(from: here)
        remaining = (stepIndex..<steps.count).reduce(0.0) { $0 + steps[$1].distance }
        let speed = here.speed > 1 ? here.speed : (mode == "walk" ? 1.4 : 11)
        arrival = Date().addingTimeInterval(remaining / speed)
        show()
        // Prompts: a heads-up, then at the turn.
        let early: CLLocationDistance = mode == "walk" ? 60 : 400
        let late: CLLocationDistance = mode == "walk" ? 15 : 60
        if metres < early, metres > late * 2, !spoken.contains("e\(stepIndex)") {
            spoken.insert("e\(stepIndex)")
            say("In \(spokenDistance(metres)), \(next.instructions)")
        } else if metres <= late, !spoken.contains("n\(stepIndex)") {
            spoken.insert("n\(stepIndex)"); spoken.insert("e\(stepIndex)")
            say(next.instructions)
        }
        if stepIndex == steps.count - 1, let dest = destination,
           here.distance(from: CLLocation(latitude: dest.coordinate.latitude, longitude: dest.coordinate.longitude)) < 30, !arrived {
            arrived = true
            say("You have arrived at \(dest.name).")
        }
        if Date().timeIntervalSince(lastActivity) > 4 { lastActivity = Date(); updateActivity() }
    }

    /// We're already past step i if the next step's start is closer than this one's.
    private func passed(_ i: Int, _ here: CLLocation) -> Bool {
        guard i + 1 < steps.count else { return false }
        let a = start(of: steps[i]).distance(from: here)
        let b = start(of: steps[i + 1]).distance(from: here)
        return b < a && b < steps[i].distance
    }

    private func start(of s: MKRoute.Step) -> CLLocation {
        let c = s.polyline.pointCount > 0 ? s.polyline.points()[0].coordinate : kCLLocationCoordinate2DInvalid
        return CLLocation(latitude: c.latitude, longitude: c.longitude)
    }

    private func show() {
        guard stepIndex < steps.count else { return }
        let s = steps[stepIndex]
        instruction = s.instructions
        symbol = Navigator.symbol(for: s.instructions)
    }

    static func symbol(for text: String) -> String {
        let t = text.lowercased()
        if t.contains("u-turn") { return "arrow.uturn.left" }
        if t.contains("roundabout") { return "arrow.triangle.turn.up.right.circle" }
        if t.contains("slight left") || t.contains("keep left") || t.contains("bear left") { return "arrow.up.left" }
        if t.contains("slight right") || t.contains("keep right") || t.contains("bear right") { return "arrow.up.right" }
        if t.contains("left") { return "arrow.turn.up.left" }
        if t.contains("right") { return "arrow.turn.up.right" }
        if t.contains("arrive") || t.contains("destination") { return "mappin.circle.fill" }
        return "arrow.up"
    }

    private func say(_ text: String) {
        guard voice else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice(language: "en-AU")
        speech.speak(u)
    }

    private func spokenDistance(_ m: CLLocationDistance) -> String {
        m >= 1000 ? String(format: "%.1f kilometres", m / 1000) : "\(Int((m / 50).rounded()) * 50) metres"
    }

    // MARK: Live Activity

    private var state: NavActivityAttributes.ContentState {
        NavActivityAttributes.ContentState(instruction: instruction, metres: metres, arrival: arrival, symbol: symbol)
    }

    private func startActivity() {
        guard ActivityAuthorizationInfo().areActivitiesEnabled, let destination else { return }
        activity = try? Activity.request(attributes: NavActivityAttributes(destination: destination.name, mode: mode), content: .init(state: state, staleDate: nil), pushType: nil)
    }

    private func updateActivity() {
        guard let activity else { return }
        let st = state
        Task { await activity.update(.init(state: st, staleDate: Date().addingTimeInterval(120))) }
    }
}

/// A link that shows where you are (or your arrival time) to anyone with it, for a set time.
/// Satchel keeps the latest position; this sends one at most every 30 seconds.
@MainActor
final class LiveSharer: ObservableObject {
    @Published private(set) var token: String?
    @Published private(set) var url: URL?
    @Published private(set) var until: Date?
    @Published private(set) var kind = "here"
    private var last = Date.distantPast
    var api: APIClient?
    var eta: (@MainActor () -> Date?)?

    var on: Bool { token != nil && (until ?? .distantPast) > Date() }

    func start(kind: String, minutes: Int, here: CLLocation?, dest: Place?, eta: Date?, mode: String) async throws -> URL? {
        guard let api else { return nil }
        if let token { try? await api.stopLive(token) }
        let r = try await api.startLive(kind: kind, minutes: minutes, at: here, dest: dest.map { ($0.name, $0.coordinate) }, eta: eta, mode: mode)
        token = r.share.token
        url = r.url.flatMap { URL(string: $0) }
        until = Date(timeIntervalSince1970: r.share.expiresAt / 1000)
        self.kind = kind
        last = Date()
        return url
    }

    func update(_ here: CLLocation) {
        guard let token, let api else { return }
        if !on { self.token = nil; url = nil; return }
        guard Date().timeIntervalSince(last) >= 30 else { return }
        last = Date()
        let e = eta?()
        Task { try? await api.moveLive(token, at: here, eta: e) }
    }

    func stop() {
        guard let token, let api else { return }
        self.token = nil; url = nil; until = nil
        Task { try? await api.stopLive(token) }
    }
}

/// Where the car is: saved when you finish driving somewhere, or by hand. Shown on the map and
/// in the widget; Siri can say where it is.
enum ParkedCar {
    static func set(_ at: CLLocationCoordinate2D, name: String = "Parked car") {
        SharedBox.update { $0.parked = SharedPoint(name: name, lat: at.latitude, lng: at.longitude); $0.parkedAt = Date() }
        WidgetCenter.shared.reloadAllTimelines()
    }
    static func clear() {
        SharedBox.update { $0.parked = nil; $0.parkedAt = nil }
    }
    static var current: (SharedPoint, Date?)? {
        let s = SharedBox.load()
        return s.parked.map { ($0, s.parkedAt) }
    }
}
