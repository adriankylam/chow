import WidgetKit
import SwiftUI
import MapKit
import ActivityKit

@main
struct SatchelWidgets: WidgetBundle {
    var body: some Widget {
        TravelTimeWidget()
        DepartureWidget()
        NavLiveActivity()
    }
}

// MARK: - Travel time home (or to work)

struct TravelEntry: TimelineEntry {
    let date: Date
    let to: String
    let minutes: Int?
    let note: String
}

struct TravelProvider: TimelineProvider {
    func placeholder(in context: Context) -> TravelEntry { TravelEntry(date: .now, to: "Home", minutes: 18, note: "by car") }
    func getSnapshot(in context: Context, completion: @escaping (TravelEntry) -> Void) { completion(placeholder(in: context)) }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TravelEntry>) -> Void) {
        Task {
            let entry = await load()
            completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60))))
        }
    }

    /// Mornings on weekdays: the time to Work; otherwise the time Home. Driving, with traffic.
    private func load() async -> TravelEntry {
        let s = SharedBox.load()
        let hour = Calendar.current.component(.hour, from: .now)
        let weekday = !Calendar.current.isDateInWeekend(.now)
        let target = (weekday && hour < 11 && s.work != nil) ? s.work : s.home
        let name = target == s.work && s.work != nil ? "Work" : "Home"
        guard let target else { return TravelEntry(date: .now, to: "Home", minutes: nil, note: "Set Home in Satchel Maps") }
        let here = CLLocationManager().location?.coordinate ?? s.here?.coordinate
        guard let here else { return TravelEntry(date: .now, to: name, minutes: nil, note: "Open Satchel Maps once") }
        let req = MKDirections.Request()
        req.source = MKMapItem(placemark: MKPlacemark(coordinate: here))
        req.destination = MKMapItem(placemark: MKPlacemark(coordinate: target.coordinate))
        req.transportType = .automobile
        req.departureDate = .now
        guard let eta = try? await MKDirections(request: req).calculateETA() else { return TravelEntry(date: .now, to: name, minutes: nil, note: "No route right now") }
        let mins = Int((eta.expectedTravelTime / 60).rounded())
        return TravelEntry(date: .now, to: name, minutes: mins, note: mins <= 2 ? "You're there" : "by car, with traffic")
    }
}

struct TravelTimeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SatchelTravelTime", provider: TravelProvider()) { e in
            VStack(alignment: .leading, spacing: 4) {
                Label(e.to, systemImage: e.to == "Work" ? "briefcase.fill" : "house.fill").font(.caption.bold()).foregroundStyle(.teal)
                if let m = e.minutes {
                    Text(m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(m) min").font(.title.bold()).minimumScaleFactor(0.6)
                }
                Text(e.note).font(.caption2).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .containerBackground(.fill.tertiary, for: .widget)
            .widgetURL(URL(string: "chow://maps/\(e.to.lowercased())"))
        }
        .configurationDisplayName("Travel time")
        .description("How long to drive home (or to work on weekday mornings).")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryInline])
    }
}

// MARK: - Next departure from a pinned stop

struct DepartureEntry: TimelineEntry {
    let date: Date
    let stop: String
    let deps: [SharedDeparture]
    let note: String
}

struct DepartureProvider: TimelineProvider {
    func placeholder(in context: Context) -> DepartureEntry { DepartureEntry(date: .now, stop: "Fairfield", deps: [], note: "") }
    func getSnapshot(in context: Context, completion: @escaping (DepartureEntry) -> Void) { completion(placeholder(in: context)) }

    func getTimeline(in context: Context, completion: @escaping (Timeline<DepartureEntry>) -> Void) {
        Task {
            let s = SharedBox.load()
            guard let stop = s.stop else {
                completion(Timeline(entries: [DepartureEntry(date: .now, stop: "No stop pinned", deps: [], note: "Pin a stop from a place's card in Satchel Maps")], policy: .after(.now.addingTimeInterval(3600))))
                return
            }
            let deps = (try? await SharedAPI.departures(s, stop: stop)) ?? []
            // One entry a minute for the next 15 minutes, so the countdown stays right.
            let entries = (0..<15).map { i -> DepartureEntry in
                let at = Date.now.addingTimeInterval(Double(i) * 60)
                return DepartureEntry(date: at, stop: stop.name, deps: deps.filter { ($0.date ?? .distantPast) > at.addingTimeInterval(-30) }, note: deps.isEmpty ? "No departures soon" : "")
            }
            completion(Timeline(entries: entries, policy: .after(.now.addingTimeInterval(15 * 60))))
        }
    }
}

struct DepartureWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SatchelDeparture", provider: DepartureProvider()) { e in
            VStack(alignment: .leading, spacing: 3) {
                Label(e.stop, systemImage: "tram.fill").font(.caption.bold()).foregroundStyle(.teal).lineLimit(1)
                ForEach(Array(e.deps.prefix(3).enumerated()), id: \.offset) { _, d in
                    HStack(spacing: 4) {
                        Text(mins(d, from: e.date)).font(.headline.monospacedDigit())
                        Text(d.towards ?? d.line ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                if !e.note.isEmpty { Text(e.note).font(.caption2).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .containerBackground(.fill.tertiary, for: .widget)
            .widgetURL(URL(string: "chow://maps"))
        }
        .configurationDisplayName("Next departure")
        .description("Live departures from the stop you pinned in Satchel Maps.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }

    private func mins(_ d: SharedDeparture, from now: Date) -> String {
        guard let at = d.date else { return "?" }
        let m = Int((at.timeIntervalSince(now) / 60).rounded(.down))
        return m <= 0 ? "Now" : "\(m) min"
    }
}

// MARK: - Navigation Live Activity

struct NavLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: NavActivityAttributes.self) { ctx in
            HStack(spacing: 12) {
                Image(systemName: ctx.state.symbol).font(.title).foregroundStyle(.teal)
                VStack(alignment: .leading, spacing: 2) {
                    Text(ctx.state.instruction).font(.headline).lineLimit(2)
                    Text("in \(dist(ctx.state.metres)) · arrive \(ctx.state.arrival, style: .time)").font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding()
            .activityBackgroundTint(Color(.systemBackground).opacity(0.85))
        } dynamicIsland: { ctx in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Image(systemName: ctx.state.symbol).font(.title2).foregroundStyle(.teal) }
                DynamicIslandExpandedRegion(.trailing) { Text(ctx.state.arrival, style: .time).font(.headline) }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading) {
                        Text(ctx.state.instruction).font(.headline).lineLimit(2)
                        Text("in \(dist(ctx.state.metres)) · to \(ctx.attributes.destination)").font(.caption).foregroundStyle(.secondary)
                    }
                }
            } compactLeading: {
                Image(systemName: ctx.state.symbol).foregroundStyle(.teal)
            } compactTrailing: {
                Text(dist(ctx.state.metres)).font(.caption.monospacedDigit())
            } minimal: {
                Image(systemName: ctx.state.symbol).foregroundStyle(.teal)
            }
            .widgetURL(URL(string: "chow://maps"))
        }
    }
}

private func dist(_ m: Double) -> String { m >= 1000 ? String(format: "%.1f km", m / 1000) : "\(Int((m / 10).rounded()) * 10) m" }
