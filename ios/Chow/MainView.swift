import SwiftUI

/// The app after linking: Today and Maps are native; Trips, Cards and Meals are the
/// web app (one shared web view), each tab remembering where it was.
struct MainView: View {
    @EnvironmentObject private var session: Session
    @StateObject private var store = Store()
    @State private var tab = Tab.today
    @ObservedObject private var router = MapsRouter.shared
    @State private var routes: [Tab: String] = [.trips: "#/trips", .cards: "#/cards", .recipes: "#/meals"]

    enum Tab: Hashable { case today, trips, maps, cards, recipes }

    var body: some View {
        TabView(selection: $tab) {
            TodayView(open: open)
                .tabItem { Label("Today", systemImage: "sun.max") }.tag(Tab.today)
            WebScreen(route: nil, active: tab == .trips)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Trips", systemImage: "airplane") }.tag(Tab.trips)
            MapsView()
                .tabItem { Label("Maps", systemImage: "map") }.tag(Tab.maps)
            WebScreen(route: nil, active: tab == .cards)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Cards", systemImage: "wallet.pass") }.tag(Tab.cards)
            WebScreen(route: nil, active: tab == .recipes)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Meals", systemImage: "fork.knife") }.tag(Tab.recipes)
        }
        .environmentObject(store)
        .task {
            // The device link, for the widgets (they call Satchel with it).
            if let link = session.link { SharedBox.update { $0.server = link.server; $0.token = link.token } }
            if router.action != nil { tab = .maps }
            await store.refresh(session: session)
        }
        // Siri, a widget or a chow://maps link: the Maps tab does the rest.
        .onChange(of: router.action) { _, a in if a != nil { tab = .maps } }
        .onChange(of: tab) { old, now in
            // The three web tabs share one web view: keep each tab's place.
            if routes[old] != nil, let here = WebHost.shared.currentRoute { routes[old] = here }
            if let route = routes[now] { WebHost.shared.show(route: route) }
            // Back from the web app: the plan or list may have changed there.
            if now == .today { Task { await store.loadMeals(session: session); await store.loadTrips(session: session) } }
        }
        .onChange(of: session.openRoute) { _, route in
            if let route { open(String(route.drop { $0 == "#" || $0 == "/" })); session.openRoute = nil }
        }
    }

    /// Opens a web route ("r/<slug>", "plan", "trips/<id>", "cards/<id>") in the right tab.
    private func open(_ route: String) {
        let target: Tab = route.hasPrefix("trips") ? .trips : route.hasPrefix("cards") ? .cards : .recipes
        routes[target] = "#/" + route
        if tab == target { WebHost.shared.show(route: "#/" + route) } else { tab = target }
    }
}
