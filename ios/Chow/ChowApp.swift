import SwiftUI

@main
struct ChowApp: App {
    @StateObject private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .onOpenURL { url in if !MapsRouter.shared.handle(url) { session.open(url: url) } }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        if session.link == nil {
            PairView()
        } else {
            MainView()
        }
    }
}
