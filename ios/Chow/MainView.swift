import SwiftUI

/// The app after linking: This week and Shopping are native; Recipes is the full web app
/// (recipes, cooking mode, meal plan, cookbooks, settings).
struct MainView: View {
    @EnvironmentObject private var session: Session
    @StateObject private var store = Store()
    @State private var tab = Tab.today
    @State private var webRoute = "#/"

    enum Tab { case today, shopping, recipes }

    var body: some View {
        TabView(selection: $tab) {
            TodayView(open: open)
                .tabItem { Label("This week", systemImage: "calendar") }.tag(Tab.today)
            ShoppingView()
                .tabItem { Label("Shopping", systemImage: "cart") }.tag(Tab.shopping)
            WebScreen(route: webRoute)
                .ignoresSafeArea(edges: .bottom)
                .tabItem { Label("Recipes", systemImage: "book") }.tag(Tab.recipes)
        }
        .environmentObject(store)
        .task { await store.refresh(session: session) }
        .onChange(of: tab) { _, now in
            // Back from the web app: the plan or list may have changed there.
            if now == .today { Task { await store.loadMeals(session: session) } }
            if now == .shopping { Task { await store.loadList(session: session) } }
        }
        .onChange(of: session.openRoute) { _, route in
            if let route { open(String(route.drop { $0 == "#" || $0 == "/" })); session.openRoute = nil }
        }
    }

    /// Opens a web route ("r/<slug>", "plan") in the Recipes tab.
    private func open(_ route: String) {
        webRoute = "#/" + route
        tab = .recipes
    }
}
