import SwiftUI
import MapKit
import CoreLocation

/// Maps tab: Apple's map (free with MapKit) with live traffic and satellite, place search on the
/// phone (MKLocalSearch), saved places from Satchel, walking and driving directions with a
/// step-by-step mode that follows where you are, and transit routes from Satchel (Google + PTV).
struct MapsView: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store
    @StateObject private var here = Here()
    @StateObject private var completer = Completer()
    @State private var camera: MapCameraPosition = .userLocation(fallback: .region(MKCoordinateRegion(
        center: CLLocationCoordinate2D(latitude: -37.7783, longitude: 145.0167), latitudinalMeters: 3000, longitudinalMeters: 3000)))
    @State private var query = ""
    @FocusState private var searching: Bool
    @State private var feature: MapFeature?
    @State private var results: [MKMapItem] = []
    @State private var saved: [SavedPlace] = []
    @State private var selected: Place?
    @State private var satellite = false
    @State private var traffic = true
    @State private var route: MKRoute?
    @State private var transit: [TransitRoute] = []
    @State private var transitLine: [CLLocationCoordinate2D] = []
    @State private var navigating = false
    @State private var problem: String?

    /// One thing on the map: a search result, a saved place or a dropped pin.
    struct Place: Identifiable, Hashable {
        let id = UUID()
        let name: String
        let address: String
        let coordinate: CLLocationCoordinate2D
        static func == (a: Place, b: Place) -> Bool { a.id == b.id }
        func hash(into h: inout Hasher) { h.combine(id) }
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                map
                VStack(spacing: 8) {
                    if navigating, let route { NavBanner(route: route, here: here.location) { stopNav() } }
                    else { searchBar }
                    if let problem { Text(problem).font(.footnote).padding(8).background(.thinMaterial, in: RoundedRectangle(cornerRadius: 8)) }
                }
                .padding(.horizontal, 12).padding(.top, 8)
            }
            .toolbar(.hidden, for: .navigationBar)
            .sheet(item: $selected) { place in
                PlaceSheet(place: place, route: $route, transit: $transit, onDirections: { mode in await directions(to: place, mode: mode) },
                           onTransitPick: { r in transitLine = r.polyline.map(Polyline.decode) ?? [] },
                           onStart: { startNav() }, onSave: { list in await save(place, list: list) })
                    .presentationDetents([.fraction(0.35), .medium, .large])
                    .presentationBackgroundInteraction(.enabled(upThrough: .medium))
            }
            .task { here.start(); await loadSaved() }
        }
    }

    private var map: some View {
        Map(position: $camera, selection: $feature) {
            UserAnnotation()
            ForEach(saved.filter { $0.lat != nil }) { p in
                Marker(p.list == "_home" ? "Home" : p.list == "_work" ? "Work" : p.name,
                       systemImage: p.list == "_home" ? "house.fill" : p.list == "_work" ? "briefcase.fill" : "heart.fill",
                       coordinate: CLLocationCoordinate2D(latitude: p.lat!, longitude: p.lng!))
                    .tint(.teal)
            }
            ForEach(results, id: \.self) { item in
                Marker(item.name ?? "Place", coordinate: item.placemark.coordinate).tint(.red)
            }
            if let route { MapPolyline(route.polyline).stroke(.teal, lineWidth: 6) }
            if transitLine.count > 1 { MapPolyline(coordinates: transitLine).stroke(.blue, lineWidth: 6) }
        }
        .mapStyle(satellite ? .hybrid(elevation: .realistic, pointsOfInterest: .all, showsTraffic: traffic)
                            : .standard(elevation: .realistic, pointsOfInterest: .all, showsTraffic: traffic))
        .mapControls { MapUserLocationButton(); MapCompass(); MapScaleView() }
        // Tap a shop, station or landmark on the map: its card, with directions.
        .onChange(of: feature) { _, f in
            guard let f else { return }
            searching = false
            selected = Place(name: f.title ?? "Place", address: "", coordinate: f.coordinate)
            feature = nil
        }
        .simultaneousGesture(TapGesture().onEnded { if searching { searching = false } })
        .overlay(alignment: .bottomTrailing) {
            Menu {
                Toggle("Satellite", isOn: $satellite)
                Toggle("Traffic", isOn: $traffic)
            } label: {
                Image(systemName: "square.3.layers.3d").padding(10).background(.thickMaterial, in: RoundedRectangle(cornerRadius: 10))
            }
            .padding(.trailing, 12).padding(.bottom, 40)
        }
    }

    private var searchBar: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search places", text: $query).submitLabel(.search).focused($searching)
                    .onSubmit { completer.clear(); searching = false; Task { await search(query) } }
                    .onChange(of: query) { _, q in completer.update(q, near: here.location) }
                if !query.isEmpty { Button { query = ""; results = []; completer.clear() } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) } }
            }
            .padding(12).background(.thickMaterial, in: Capsule())
                if searching || !query.isEmpty {
                    // Leave search: hide the keyboard and the suggestions.
                    Button("Cancel") { searching = false; query = ""; results = []; completer.clear() }
                        .padding(.horizontal, 12).padding(.vertical, 10).background(.thickMaterial, in: Capsule())
                }
            }
            if !suggestions.isEmpty || !completer.items.isEmpty { suggestList }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    chip("Home", "house") { if let h = saved.first(where: { $0.list == "_home" }) { open(h) } else { problem = "Set Home from a place's card." } }
                    chip("Work", "briefcase") { if let w = saved.first(where: { $0.list == "_work" }) { open(w) } else { problem = "Set Work from a place's card." } }
                    chip("Coffee", "cup.and.saucer") { Task { await search("coffee") } }
                    chip("Food", "fork.knife") { Task { await search("restaurants") } }
                    chip("Stations", "tram") { Task { await search("train station") } }
                    chip("Saved", "heart") { results = []; camera = .automatic }
                }
            }
        }
    }

    /// Saved places that match what's typed, shown above Apple's suggestions.
    private var suggestions: [SavedPlace] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard q.count >= 2 else { return [] }
        return Array(saved.filter { "\($0.name) \($0.address ?? "")".lowercased().contains(q) }.prefix(3))
    }

    private var suggestList: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(suggestions) { p in
                suggestRow("heart.fill", p.list == "_home" ? "Home" : p.list == "_work" ? "Work" : p.name, p.address ?? "") {
                    completer.clear(); searching = false; query = p.name; open(p)
                }
            }
            ForEach(completer.items.prefix(6), id: \.self) { c in
                suggestRow("mappin", c.title, c.subtitle) { completer.clear(); searching = false; query = c.title; Task { await choose(c) } }
            }
        }
        .padding(6).background(.thickMaterial, in: RoundedRectangle(cornerRadius: 16))
    }

    private func suggestRow(_ icon: String, _ title: String, _ sub: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon).foregroundStyle(.secondary).frame(width: 20)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.subheadline.weight(.semibold)).lineLimit(1)
                    if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 7).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// A tapped suggestion: look it up (free, on the phone) and open its card.
    private func choose(_ c: MKLocalSearchCompletion) async {
        problem = nil
        do {
            let r = try await MKLocalSearch(request: MKLocalSearch.Request(completion: c)).start()
            results = r.mapItems
            // A place (it has an address line) opens straight away; a kind of place ("coffee") shows them all.
            if let one = r.mapItems.first, r.mapItems.count == 1 || !c.subtitle.isEmpty {
                camera = .region(MKCoordinateRegion(center: one.placemark.coordinate, latitudinalMeters: 800, longitudinalMeters: 800))
                pick(one)
            } else { camera = .automatic }
        } catch { problem = "Couldn't find \(c.title)." }
    }

    private func chip(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Label(title, systemImage: icon).font(.subheadline).padding(.horizontal, 12).padding(.vertical, 7).background(.thickMaterial, in: Capsule()) }
            .buttonStyle(.plain)
    }

    private func open(_ p: SavedPlace) {
        guard let lat = p.lat, let lng = p.lng else { return }
        let place = Place(name: p.list == "_home" ? "Home" : p.list == "_work" ? "Work" : p.name, address: p.address ?? "", coordinate: CLLocationCoordinate2D(latitude: lat, longitude: lng))
        camera = .region(MKCoordinateRegion(center: place.coordinate, latitudinalMeters: 800, longitudinalMeters: 800))
        selected = place
    }

    private func search(_ text: String) async {
        problem = nil
        let req = MKLocalSearch.Request()
        req.naturalLanguageQuery = text
        if let loc = here.location { req.region = MKCoordinateRegion(center: loc.coordinate, latitudinalMeters: 8000, longitudinalMeters: 8000) }
        do {
            let r = try await MKLocalSearch(request: req).start()
            results = r.mapItems
            camera = .automatic
            if r.mapItems.count == 1, let one = r.mapItems.first { pick(one) }
        } catch { problem = "Nothing found for \(text)." }
    }

    private func pick(_ item: MKMapItem) {
        selected = Place(name: item.name ?? "Place", address: [item.placemark.thoroughfare, item.placemark.locality].compactMap { $0 }.joined(separator: ", "), coordinate: item.placemark.coordinate)
    }

    private func loadSaved() async {
        guard let link = session.link else { return }
        saved = (try? await APIClient(link: link).savedPlaces(household: store.household)) ?? []
    }

    private func save(_ place: Place, list: String) async {
        guard let link = session.link else { return }
        do {
            try await APIClient(link: link).savePlace(household: store.household, list: list, name: place.name, address: place.address, lat: place.coordinate.latitude, lng: place.coordinate.longitude)
            await loadSaved()
        } catch { problem = "Couldn't save: \(error.localizedDescription)" }
    }

    /// Walking or driving with Apple (free, with steps); transit from Satchel.
    private func directions(to place: Place, mode: String) async {
        route = nil; transit = []; transitLine = []
        if mode == "transit" {
            guard let link = session.link, let from = here.location?.coordinate else { problem = "Turn on location to get public transport routes."; return }
            do { transit = try await APIClient(link: link).transit(from: (from.latitude, from.longitude), to: (place.coordinate.latitude, place.coordinate.longitude)) }
            catch { problem = "No public transport routes: \(error.localizedDescription)" }
            if let first = transit.first { transitLine = first.polyline.map(Polyline.decode) ?? [] }
            return
        }
        let req = MKDirections.Request()
        req.source = MKMapItem.forCurrentLocation()
        req.destination = MKMapItem(placemark: MKPlacemark(coordinate: place.coordinate))
        req.transportType = mode == "drive" ? .automobile : .walking
        do {
            route = try await MKDirections(request: req).calculate().routes.first
            if let route { camera = .rect(route.polyline.boundingMapRect.insetBy(dx: -800, dy: -800)) }
        } catch { problem = "No route found." }
    }

    private func startNav() {
        guard route != nil else { return }
        selected = nil
        navigating = true
        here.precise(true)
        camera = .userLocation(followsHeading: true, fallback: .automatic)
    }
    private func stopNav() { navigating = false; here.precise(false); route = nil }
}

/// The place's card: directions by mode, routes, save.
private struct PlaceSheet: View {
    let place: MapsView.Place
    @Binding var route: MKRoute?
    @Binding var transit: [TransitRoute]
    let onDirections: (String) async -> Void
    let onTransitPick: (TransitRoute) -> Void
    let onStart: () -> Void
    let onSave: (String) async -> Void
    @State private var mode = "drive"
    @State private var busy = false

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(place.name).font(.title2.bold())
                    if !place.address.isEmpty { Text(place.address).foregroundStyle(.secondary) }
                }
                Picker("How", selection: $mode) {
                    Text("Car").tag("drive"); Text("Public transport").tag("transit"); Text("Walk").tag("walk")
                }
                .pickerStyle(.segmented)
                .onChange(of: mode) { _, m in Task { busy = true; await onDirections(m); busy = false } }
                HStack {
                    Button { Task { busy = true; await onDirections(mode); busy = false } } label: { Label("Directions", systemImage: "arrow.triangle.turn.up.right.diamond.fill") }
                        .buttonStyle(.borderedProminent).tint(.teal)
                    Menu {
                        Button("Favourites") { Task { await onSave("Favourites") } }
                        Button("Set as Home") { Task { await onSave("_home") } }
                        Button("Set as Work") { Task { await onSave("_work") } }
                    } label: { Label("Save", systemImage: "heart") }
                        .buttonStyle(.bordered)
                    if busy { ProgressView() }
                }
            }
            if let route {
                Section {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(minutes(route.expectedTravelTime)).font(.title3.bold())
                            Text(distance(route.distance)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Start", action: onStart).buttonStyle(.borderedProminent).tint(.green)
                    }
                    ForEach(route.steps.filter { !$0.instructions.isEmpty }, id: \.self) { s in
                        VStack(alignment: .leading) { Text(s.instructions); Text(distance(s.distance)).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
            if !transit.isEmpty {
                Section("Public transport") {
                    ForEach(transit) { r in
                        Button { onTransitPick(r) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("\(r.minutes) min").font(.headline)
                                HStack(spacing: 4) {
                                    ForEach(Array(r.steps.enumerated()), id: \.offset) { _, s in
                                        if s.mode == "transit" {
                                            Text(s.line ?? "").font(.caption.bold()).padding(.horizontal, 6).padding(.vertical, 2)
                                                .background(Color(hex: s.color) ?? .gray, in: RoundedRectangle(cornerRadius: 4))
                                                .foregroundStyle(Color(hex: s.textColor) ?? .white)
                                        } else {
                                            Label("\(s.minutes ?? 0)", systemImage: s.mode == "walk" ? "figure.walk" : "car").font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }
                                ForEach(r.steps.filter { $0.mode == "transit" }, id: \.self) { s in
                                    Text("\(s.fromText ?? "") \(s.from ?? "") → \(s.to ?? "")").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func minutes(_ t: TimeInterval) -> String { let m = Int((t / 60).rounded()); return m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(m) min" }
}

private func distance(_ m: CLLocationDistance) -> String { m >= 1000 ? String(format: "%.1f km", m / 1000) : "\(Int((m / 10).rounded()) * 10) m" }

/// Step-by-step: the next turn, from where you are along the route.
private struct NavBanner: View {
    let route: MKRoute
    let here: CLLocation?
    let onEnd: () -> Void

    var body: some View {
        let next = nextStep()
        HStack(spacing: 12) {
            Image(systemName: "arrow.turn.up.right").font(.title)
            VStack(alignment: .leading) {
                Text(next.map { $0.0.instructions } ?? "Arrived").font(.headline)
                if let d = next?.1 { Text("in \(distance(d))").font(.subheadline).opacity(0.85) }
            }
            Spacer()
            Button("End", action: onEnd).buttonStyle(.bordered).tint(.white)
        }
        .padding(14).foregroundStyle(.white).background(.teal, in: RoundedRectangle(cornerRadius: 14))
    }

    /// The first step whose end is still ahead (more than 15 m away), and how far to it.
    private func nextStep() -> (MKRoute.Step, CLLocationDistance)? {
        let steps = route.steps.filter { !$0.instructions.isEmpty }
        guard let here else { return steps.first.map { ($0, $0.distance) } }
        var best: (Int, CLLocationDistance)?
        for (i, s) in steps.enumerated() {
            let pts = s.polyline.points()
            let n = s.polyline.pointCount
            guard n > 0 else { continue }
            let c = pts[0].coordinate // a step's instruction applies where it starts
            let d = here.distance(from: CLLocation(latitude: c.latitude, longitude: c.longitude))
            if best == nil || d < best!.1 { best = (i, d) }
        }
        guard let (i, d) = best else { return nil }
        if d < 15, i + 1 < steps.count {
            let s = steps[i + 1]; let c = s.polyline.points()[0].coordinate
            return (s, here.distance(from: CLLocation(latitude: c.latitude, longitude: c.longitude)))
        }
        return (steps[i], d)
    }
}

/// Where the phone is (when in use only).
@MainActor
final class Here: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var location: CLLocation?
    private let manager = CLLocationManager()

    func start() {
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.requestWhenInUseAuthorization()
        manager.startUpdatingLocation()
    }
    func precise(_ on: Bool) {
        manager.desiredAccuracy = on ? kCLLocationAccuracyBestForNavigation : kCLLocationAccuracyHundredMeters
        manager.distanceFilter = on ? 5 : 50
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { @MainActor in self.location = last }
    }
}

/// Google's encoded polyline.
enum Polyline {
    static func decode(_ s: String) -> [CLLocationCoordinate2D] {
        var out: [CLLocationCoordinate2D] = []
        let bytes = Array(s.utf8)
        var i = 0, lat = 0, lng = 0
        while i < bytes.count {
            var values = [0, 0]
            for k in 0..<2 {
                var shift = 0, result = 0, b = 0
                repeat { b = Int(bytes[i]) - 63; i += 1; result |= (b & 0x1f) << shift; shift += 5 } while b >= 0x20 && i < bytes.count
                values[k] = (result & 1) != 0 ? ~(result >> 1) : (result >> 1)
            }
            lat += values[0]; lng += values[1]
            out.append(CLLocationCoordinate2D(latitude: Double(lat) / 1e5, longitude: Double(lng) / 1e5))
        }
        return out
    }
}

extension Color {
    /// "#094c8d" -> Color
    init?(hex: String?) {
        guard var h = hex?.trimmingCharacters(in: .whitespaces), !h.isEmpty else { return nil }
        if h.hasPrefix("#") { h.removeFirst() }
        guard h.count == 6, let v = Int(h, radix: 16) else { return nil }
        self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }
}


/// Apple's suggestions while typing (MKLocalSearchCompleter: on the phone, free, no Google).
@MainActor
final class Completer: NSObject, ObservableObject, MKLocalSearchCompleterDelegate {
    @Published var items: [MKLocalSearchCompletion] = []
    private let completer = MKLocalSearchCompleter()

    override init() {
        super.init()
        completer.delegate = self
        completer.resultTypes = [.pointOfInterest, .address]
    }

    func update(_ text: String, near: CLLocation?) {
        let q = text.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { clear(); return }
        if let near { completer.region = MKCoordinateRegion(center: near.coordinate, latitudinalMeters: 30000, longitudinalMeters: 30000) }
        completer.queryFragment = q
    }

    func clear() { completer.cancel(); items = [] }

    nonisolated func completerDidUpdateResults(_ c: MKLocalSearchCompleter) {
        let found = c.results
        Task { @MainActor in self.items = found }
    }
    nonisolated func completer(_ c: MKLocalSearchCompleter, didFailWithError error: Error) {
        Task { @MainActor in self.items = [] }
    }
}
