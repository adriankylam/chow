import SwiftUI

/// Today: the next trip (tap to open it), then the week's meals. Tapping a recipe opens it in the full app.
/// Cards stay in their own tab.
struct TodayView: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store
    let open: (String) -> Void
    @State private var settings = false

    var body: some View {
        NavigationStack {
            List {
                if let trip = store.nextTrip, let start = trip.start {
                    Section("Next trip") {
                        Button { open("trips/\(trip.id)") } label: { NextTripRow(trip: trip, start: start) }
                            .buttonStyle(.plain)
                    }
                }
                if let meals = store.meals {
                    if meals.meals.isEmpty {
                        ContentUnavailableView {
                            Label("Nothing planned", systemImage: "fork.knife")
                        } description: {
                            Text("Plan the week in Meals › Meal planner.")
                        } actions: {
                            Button("Open the meal plan") { open("plan") }
                        }
                        .listRowBackground(Color.clear)
                    }
                    ForEach(meals.days) { group in
                        Section(DayWords.say(group.day, today: meals.today)) {
                            ForEach(group.meals) { meal in MealRow(meal: meal, open: open) }
                        }
                    }
                } else if let p = store.problem {
                    ContentUnavailableView("Can't reach Satchel", systemImage: "wifi.exclamationmark", description: Text(p))
                } else {
                    HStack { Spacer(); ProgressView(); Spacer() }.listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .environment(\.defaultMinListRowHeight, 40)
            .refreshable { await store.refresh(session: session) }
            .navigationTitle("Today")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { HouseholdMenu() }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { settings = true } label: { Image(systemName: "gearshape") }.accessibilityLabel("Settings")
                }
            }
            .sheet(isPresented: $settings) { SettingsSheet() }
        }
    }
}

struct NextTripRow: View {
    let trip: TripsPage.Trip
    let start: String

    var body: some View {
        let today = DayWords.iso(Date())
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(trip.name).font(.title3.weight(.semibold))
                    if let place = trip.place?.name, place != trip.name { Text(place).font(.subheadline).foregroundStyle(.secondary) }
                }
                Spacer()
                Text(DayWords.countdown(start: start, end: trip.end, today: today))
                    .font(.headline).foregroundStyle(.teal)
            }
            if let items = trip.items, items > 0 {
                let packed = trip.packed ?? 0
                ProgressView(value: Double(packed), total: Double(items)).tint(.green)
                Text("\(packed) of \(items) packed").font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}

struct MealRow: View {
    let meal: MealsAhead.Meal
    let open: (String) -> Void

    var body: some View {
        let row = HStack(spacing: 10) {
            Text(meal.type.capitalized)
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                .frame(width: 70, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                Text(meal.title).foregroundStyle(.primary)
                let sub = [DayWords.minutes(meal.recipe?.totalMin), (meal.note ?? "").isEmpty ? nil : meal.note].compactMap { $0 }
                if !sub.isEmpty { Text(sub.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
        }
        if let route = meal.route {
            Button { open(route) } label: { row.contentShape(Rectangle()) }.buttonStyle(.plain)
        } else {
            row
        }
    }
}

/// Picks the household when someone belongs to more than one.
struct HouseholdMenu: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store

    var body: some View {
        if let me = store.me, me.households.count > 1 {
            Menu {
                Picker("Household", selection: Binding(get: { store.household ?? "" }, set: { id in
                    store.household = id
                    store.listId = nil
                    Task { await store.refresh(session: session) }
                })) {
                    ForEach(me.households) { Text($0.name).tag($0.id) }
                }
            } label: {
                Image(systemName: "house")
            }
            .accessibilityLabel("Household")
        }
    }
}

struct SettingsSheet: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false

    var body: some View {
        NavigationStack {
            Form {
                if let me = store.me {
                    Section("Signed in") {
                        LabeledContent("Email", value: me.user.email)
                        if let role = store.role { LabeledContent("Role", value: role.capitalized) }
                        if let server = session.link?.server.host { LabeledContent("Server", value: server) }
                    }
                }
                Section {
                    Button("Clear the offline copy") { Task { await WebHost.shared.clearOffline(); dismiss() } }
                    Button("Unlink this iPhone", role: .destructive) { confirm = true }
                } footer: {
                    Text("Unlinking forgets this phone's sign-in. Your recipes stay on the server. Remove the phone from Settings › Phones on the web to end its token there too.")
                }
                Section {
                    LabeledContent("Version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    LabeledContent("Build", value: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Unlink this iPhone?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Unlink", role: .destructive) { dismiss(); session.signOut() }
            }
        }
    }
}
