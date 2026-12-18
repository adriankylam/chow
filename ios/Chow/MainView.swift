import SwiftUI

/// The app after linking: This week and Shopping are native; Trips, Cards and Recipes are the
/// web app (one shared web view), each tab remembering where it was.
struct MainView: View {
    @EnvironmentObject private var session: Session
    @StateObject private var store = Store()
    @State private var tab = Tab.today
    @State private var routes: [Tab: String] = [.trips: "#/trips", .cards: "#/cards", .recipes: "#/"]

    enum Tab: Hashable { case today, shopping, trips, cards, recipes }

    var body: some View {
        TabView(selection: $tab) {
            TodayView(open: open)
                .tabItem { Label("This week", systemImage: "calendar") }.tag(Tab.today)
            ShoppingView()
                .tabItem { Label("Shopping", systemImage: "cart") }.tag(Tab.shopping)
            WebScreen(route: nil)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Trips", systemImage: "airplane") }.tag(Tab.trips)
            WebScreen(route: nil)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Cards", systemImage: "wallet.pass") }.tag(Tab.cards)
            WebScreen(route: nil)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Recipes", systemImage: "book") }.tag(Tab.recipes)
        }
        .environmentObject(store)
        .task { await store.refresh(session: session) }
        .onChange(of: tab) { old, now in
            // The three web tabs share one web view: keep each tab's place.
            if routes[old] != nil, let here = WebHost.shared.currentRoute { routes[old] = here }
            if let route = routes[now] { WebHost.shared.show(route: route) }
            // Back from the web app: the plan or list may have changed there.
            if now == .today { Task { await store.loadMeals(session: session) } }
            if now == .shopping { Task { await store.loadList(session: session) } }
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
