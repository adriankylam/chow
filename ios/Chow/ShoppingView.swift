import SwiftUI

/// The shopping list, native: tick things off with one tap, add with the field at the top.
/// It checks for changes every few seconds, so two people can shop from one list.
struct ShoppingView: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store
    @Environment(\.scenePhase) private var phase
    @State private var adding = ""
    @State private var showDone = false
    @FocusState private var addFocus: Bool

    var body: some View {
        NavigationStack {
            List {
                if store.canCook, store.list != nil {
                    HStack {
                        Image(systemName: "plus.circle.fill").foregroundStyle(.tint)
                        TextField("Add an item", text: $adding)
                            .focused($addFocus)
                            .submitLabel(.done)
                            .onSubmit { let t = adding; adding = ""; Task { await store.add(t, session: session) }; addFocus = true }
                    }
                }
                if let list = store.list {
                    if list.items.isEmpty {
                        Text("Nothing on this list yet.").foregroundStyle(.secondary)
                    }
                    ForEach(list.sections) { section in
                        Section {
                            ForEach(section.items) { item in ItemRow(item: item) }
                        } header: {
                            if list.sections.count > 1 || section.aisle != "Other" { Text(section.aisle) }
                        }
                    }
                    if !list.done.isEmpty {
                        Section {
                            DisclosureGroup("Ticked (\(list.done.count))", isExpanded: $showDone) {
                                ForEach(list.done) { item in ItemRow(item: item) }
                                if store.canCook {
                                    Button("Clear ticked items", role: .destructive) { Task { await store.clearTicked(session: session) } }
                                }
                            }
                        }
                    }
                } else if store.lists.isEmpty && store.me != nil {
                    ContentUnavailableView("No shopping lists", systemImage: "cart", description: Text("Make one in Recipes › Shopping lists."))
                        .listRowBackground(Color.clear)
                } else if let p = store.problem {
                    ContentUnavailableView("Can't reach Satchel", systemImage: "wifi.exclamationmark", description: Text(p))
                } else {
                    HStack { Spacer(); ProgressView(); Spacer() }.listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .environment(\.defaultMinListRowHeight, 40)
            .refreshable { await store.loadLists(session: session) }
            .navigationTitle(store.list?.list.name ?? "Shopping")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if store.lists.count > 1 {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Picker("List", selection: Binding(get: { store.listId ?? "" }, set: { id in
                                store.listId = id
                                Task { await store.loadList(session: session) }
                            })) {
                                ForEach(store.lists) { l in Text(l.name).tag(l.id) }
                            }
                        } label: { Image(systemName: "list.bullet") }
                        .accessibilityLabel("Choose a list")
                    }
                }
            }
            .task(id: phase) {
                // While the list is on screen and the app is open: look for changes every 6 seconds.
                guard phase == .active else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(6))
                    await store.checkList(session: session)
                }
            }
        }
    }
}

struct ItemRow: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var store: Store
    let item: ListPage.Item

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            Task { await store.tick(item, session: session) }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: item.checked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(item.checked ? Color.accentColor : Color.secondary)
                    .font(.title3)
                Text(item.words)
                    .strikethrough(item.checked)
                    .foregroundStyle(item.checked ? .secondary : .primary)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!store.canCook)
        .accessibilityAddTraits(item.checked ? .isSelected : [])
    }
}
