import Foundation

/// What the native screens show: who this is, the meals ahead and the chosen shopping list.
@MainActor
final class Store: ObservableObject {
    @Published var me: Me?
    @Published var household: String? {
        didSet { UserDefaults.standard.set(household, forKey: "household") }
    }
    @Published var meals: MealsAhead?
    @Published var nextTrip: TripsPage.Trip?
    @Published var lists: [ListsPage.Summary] = []
    @Published var listId: String? {
        didSet { UserDefaults.standard.set(listId, forKey: "list") }
    }
    @Published var list: ListPage?
    @Published var problem: String?

    init() {
        household = UserDefaults.standard.string(forKey: "household")
        listId = UserDefaults.standard.string(forKey: "list")
    }

    var role: String? { me?.households.first { $0.id == household }?.role }
    var canCook: Bool { (role ?? "viewer") != "viewer" }

    private func client(_ session: Session) -> APIClient? { session.link.map { APIClient(link: $0) } }

    /// Handles an error: a removed device signs out; anything else shows as a note.
    private func note(_ error: Error, _ session: Session) {
        if let e = error as? APIError, e.code == "device_signin" {
            session.signOut(reason: e.errorDescription)
        } else {
            problem = error.localizedDescription
        }
    }

    func refresh(session: Session) async {
        guard let api = client(session) else { return }
        do {
            let me = try await api.me()
            self.me = me
            if household == nil || !me.households.contains(where: { $0.id == household }) {
                household = me.user.prefs?.household.flatMap { h in me.households.first { $0.id == h }?.id } ?? me.households.first?.id
            }
            problem = nil
            await loadMeals(session: session)
            await loadTrips(session: session)
            await loadLists(session: session)
        } catch { note(error, session) }
    }

    func loadMeals(session: Session) async {
        guard let api = client(session), household != nil else { return }
        do { meals = try await api.mealsAhead(household: household, days: 7); problem = nil }
        catch { note(error, session) }
    }

    func loadTrips(session: Session) async {
        guard let api = client(session), household != nil else { return }
        guard let page = try? await api.trips(household: household) else { return }
        let today = DayWords.iso(Date())
        nextTrip = page.trips
            .filter { t in guard let s = t.start else { return false }; return (t.end ?? s) >= today }
            .sorted { ($0.start ?? "") < ($1.start ?? "") }
            .first
    }

    func loadLists(session: Session) async {
        guard let api = client(session), household != nil else { return }
        do {
            lists = try await api.lists(household: household).lists
            if listId == nil || !lists.contains(where: { $0.id == listId }) {
                let preferred = me?.user.prefs?.list
                listId = lists.first { $0.id == preferred }?.id ?? lists.first?.id
            }
            await loadList(session: session)
        } catch { note(error, session) }
    }

    func loadList(session: Session) async {
        guard let api = client(session), let id = listId else { list = nil; return }
        do { list = try await api.list(id); problem = nil }
        catch { note(error, session) }
    }

    /// Cheap check (one row) before loading the list again; another person may be shopping too.
    func checkList(session: Session) async {
        guard let api = client(session), let id = listId, let current = list, current.list.id == id else { return }
        if let rev = try? await api.listRev(id), rev != current.list.rev { await loadList(session: session) }
    }

    /// Ticks at once on screen, then tells the server; puts it back if that fails.
    func tick(_ item: ListPage.Item, session: Session) async {
        guard let api = client(session), let i = list?.items.firstIndex(where: { $0.id == item.id }) else { return }
        let now = !item.checked
        list?.items[i].checked = now
        do { try await api.tick(item: item.id, checked: now); await loadList(session: session) }
        catch {
            if let j = list?.items.firstIndex(where: { $0.id == item.id }) { list?.items[j].checked = !now }
            note(error, session)
        }
    }

    func add(_ text: String, session: Session) async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api = client(session), let id = listId, !words.isEmpty else { return }
        do { try await api.addItem(list: id, text: words); await loadList(session: session) }
        catch { note(error, session) }
    }

    func clearTicked(session: Session) async {
        guard let api = client(session), let id = listId else { return }
        do { try await api.clearTicked(list: id); await loadList(session: session) }
        catch { note(error, session) }
    }
}

/// Day headings: "Today", "Tomorrow", then "Wednesday 16 December".
enum DayWords {
    static func say(_ day: String, today: String) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_AU_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: day), let t = f.date(from: today) else { return day }
        let diff = Int((d.timeIntervalSince(t) / 86400).rounded())
        if diff == 0 { return "Today" }
        if diff == 1 { return "Tomorrow" }
        if diff == -1 { return "Yesterday" }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_AU")
        out.timeZone = TimeZone(identifier: "UTC")
        out.dateFormat = "EEEE d MMMM"
        return out.string(from: d)
    }

    /// Today in Melbourne-style local time as yyyy-MM-dd.
    static func iso(_ date: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_AU_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    /// "In 12 days", "Tomorrow", "Now" for a trip's start and end.
    static func countdown(start: String, end: String?, today: String) -> String {
        if (end ?? start) >= today && start <= today { return "Now" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_AU_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        guard let s = f.date(from: start), let t = f.date(from: today) else { return "" }
        let n = Int((s.timeIntervalSince(t) / 86400).rounded())
        return n == 1 ? "Tomorrow" : "In \(n) days"
    }

    static func minutes(_ m: Int?) -> String? {
        guard let m, m > 0 else { return nil }
        if m < 60 { return "\(m) min" }
        return m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
    }
}
