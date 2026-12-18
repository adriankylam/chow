import SwiftUI
import WebKit

/// One web view for the whole app, kept alive so the app's offline data and sync stay warm.
/// It loads the web app bundled in the app (Web/) from chow-app://localhost, and the scheme
/// handler below sends /api/* to the server with this device's token (the page never sees it).
@MainActor
final class WebHost: NSObject, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    static let shared = WebHost()
    static let scheme = "chow-app"
    static let origin = URL(string: "chow-app://localhost/")!

    private(set) lazy var webView: WKWebView = makeWebView()
    private let assets = WebAssets()
    weak var session: Session?
    private var loaded = false
    /// True once the page has finished loading; a route set before that would be lost.
    private var ready = false
    /// A route asked for before the page first loaded.
    private var pending: String?

    private func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(assets, forURLScheme: Self.scheme)
        config.websiteDataStore = .default()
        let controller = WKUserContentController()
        // Tell the page it's inside the app before any of its scripts run.
        controller.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.shell = 'ios';",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(self, name: "chow")
        // Cards are kept in this iPhone's Keychain only: the page asks for them here.
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "cards")
        config.userContentController = controller
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        // Swipe from the left edge to go back (and from the right to go forward), like Safari.
        // Every screen in the web app is its own #/ route, so a recipe goes back to the list.
        view.allowsBackForwardNavigationGestures = true
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        #if DEBUG
        view.isInspectable = true
        #endif
        assets.onSignedOut = { [weak self] message in
            Task { @MainActor in self?.session?.signOut(reason: message) }
        }
        return view
    }

    func configure(link: PairLink, session: Session) {
        self.session = session
        assets.link = link
        // The page loads on the first show(route:), straight at that tab's route, so tapping
        // Trips or Cards never flashes Recipes first.
        if !loaded, let hash = pending { pending = nil; start(at: hash) }
    }

    private func start(at hash: String) {
        loaded = true
        ready = false
        webView.load(URLRequest(url: URL(string: hash, relativeTo: Self.origin) ?? Self.origin))
    }

    /// Shows a route such as "#/r/<slug>" in the web app.
    func show(route: String) {
        let hash = route.hasPrefix("#") ? route : "#/\(route)"
        if !loaded {
            if assets.link != nil { start(at: hash) } else { pending = hash }
            return
        }
        guard ready else { pending = hash; return }
        webView.evaluateJavaScript("location.hash = \(Self.jsString(hash))")
    }

    /// The web app's current route ("#/trips/..."), to come back to it later.
    var currentRoute: String? {
        guard let f = webView.url?.fragment, !f.isEmpty else { return nil }
        return "#" + f
    }

    /// Clears the bundled page's stored recipes and starts fresh (after signing out).
    func reset() {
        assets.link = nil
        loaded = false
        ready = false
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        webView.loadHTMLString("", baseURL: nil)
    }

    /// Removes the app's offline copy on this iPhone and starts it again (stays linked).
    func clearOffline() async {
        await WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        if loaded { ready = false; webView.load(URLRequest(url: Self.origin)) }
    }

    // The page has loaded: go to a tab's route asked for while it was loading (tapping Cards
    // right after opening the app used to show Recipes).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        if let hash = pending {
            pending = nil
            webView.evaluateJavaScript("if (location.hash !== \(Self.jsString(hash))) location.hash = \(Self.jsString(hash))")
        }
    }

    static func jsString(_ s: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: [s])
        let arr = data.flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        return String(arr.dropFirst().dropLast())
    }

    // Links to other sites open in Safari; the app itself stays on chow-app://.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == Self.scheme || url.scheme == "about" { return .allow }
        if action.targetFrame?.isMainFrame == false { return .cancel }
        if ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    // The page's card store: await window.webkit.messageHandlers.cards.postMessage({ op, ... }).
    // Cards never leave this iPhone except through iCloud Keychain, and once, unsaved, to be
    // signed as an Apple Wallet pass.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else { return replyHandler(nil, "Bad request") }
        switch op {
        case "list":
            replyHandler(["cards": CardStore.all()], nil)
        case "put":
            guard let card = body["card"] as? [String: Any] else { return replyHandler(nil, "No card") }
            CardStore.put(card) ? replyHandler(["card": card], nil) : replyHandler(nil, "This iPhone couldn't save the card. Try a smaller logo.")
        case "remove":
            CardStore.remove(body["id"] as? String ?? "")
            replyHandler(["ok": true], nil)
        case "wallet":
            guard let id = body["id"] as? String, let card = CardStore.get(id) else { return replyHandler(nil, "No such card") }
            guard let link = assets.link else { return replyHandler(nil, "This iPhone isn't linked") }
            CardTools.addPass(card: card, link: link)
            replyHandler(["ok": true], nil)
        case "unlock":
            CardTools.unlock(body["reason"] as? String ?? "Show the card's PIN") { ok in replyHandler(["ok": ok], nil) }
        case "walletMany":
            let ids = body["ids"] as? [String] ?? []
            let cards = ids.compactMap { CardStore.get($0) }
            guard let link = assets.link else { return replyHandler(nil, "This iPhone isn't linked") }
            guard !cards.isEmpty else { return replyHandler(nil, "No cards picked") }
            CardTools.addPasses(cards: cards, link: link) { n in replyHandler(["added": n], nil) }
        default:
            replyHandler(nil, "Unknown request")
        }
    }

    // Messages from the page: window.webkit.messageHandlers.chow.postMessage({ type: ... })
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "signout":
            session?.signOut(reason: nil)
        case "haptic":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case "scan":
            CardTools.scan { [weak self] value, type in
                let answer: Any = value.map { ["value": $0, "type": type ?? "code128"] } ?? NSNull()
                let json = (try? JSONSerialization.data(withJSONObject: [answer])).flatMap { String(data: $0, encoding: .utf8) } ?? "[null]"
                self?.webView.evaluateJavaScript("window.chowScanned && window.chowScanned(\(json)[0])")
            }
        default:
            break
        }
    }
}

/// The app screen: the shared web view, full screen.
struct WebScreen: UIViewRepresentable {
    let route: String?
    /// Several tabs share the one web view; only the selected tab's screen holds it, or a
    /// hidden tab could take it and leave the visible one blank.
    var active = true
    @EnvironmentObject var session: Session

    func makeUIView(context: Context) -> UIView {
        let host = UIView()
        host.backgroundColor = .systemBackground
        return host
    }

    func updateUIView(_ host: UIView, context: Context) {
        guard let link = session.link else { return }
        let web = WebHost.shared
        web.configure(link: link, session: session)
        guard active else { return }
        if web.webView.superview !== host {
            web.webView.removeFromSuperview()
            web.webView.translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(web.webView)
            NSLayoutConstraint.activate([
                web.webView.leadingAnchor.constraint(equalTo: host.leadingAnchor),
                web.webView.trailingAnchor.constraint(equalTo: host.trailingAnchor),
                web.webView.topAnchor.constraint(equalTo: host.topAnchor),
                web.webView.bottomAnchor.constraint(equalTo: host.bottomAnchor),
            ])
        }
        if let route, context.coordinator.shown != route {
            context.coordinator.shown = route
            web.show(route: route)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var shown: String? }
}

/// Serves the bundled web app, the shared stylesheet (live, with an offline copy) and proxies
/// /api/* to the server with the device token.
final class WebAssets: NSObject, @preconcurrency WKURLSchemeHandler, @unchecked Sendable {
    var link: PairLink? {
        get { lock.withLock { _link } }
        set { lock.withLock { _link = newValue } }
    }
    var onSignedOut: ((String) -> Void)?

    private var _link: PairLink?
    private let lock = NSLock()
    private var running = Set<ObjectIdentifier>()
    private let root = Bundle.main.resourceURL!.appendingPathComponent("Web")
    static let liveStylesheet = URL(string: "https://adrianlam.com/shared/1/mini.css")!

    // The same policy as the website (public/_headers), for pages served from the app.
    static let csp = "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

    static let types: [String: String] = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
        "svg": "image/svg+xml", "png": "image/png", "webp": "image/webp", "jpg": "image/jpeg", "ico": "image/x-icon", "json": "application/json",
        "webmanifest": "application/manifest+json", "txt": "text/plain; charset=utf-8",
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        lock.withLock { _ = running.insert(ObjectIdentifier(task)) }
        let url = task.request.url!
        let path = url.path.isEmpty ? "/" : url.path
        if path.hasPrefix("/api/") { return proxy(task, path: path, query: url.query) }
        if path == "/shared/mini.css" { return stylesheet(task) }
        serveFile(task, path: path)
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        lock.withLock { _ = running.remove(ObjectIdentifier(task)) }
    }

    private func isRunning(_ task: WKURLSchemeTask) -> Bool {
        lock.withLock { running.contains(ObjectIdentifier(task)) }
    }

    private func finish(_ task: WKURLSchemeTask, status: Int, headers: [String: String], body: Data) {
        DispatchQueue.main.async {
            guard self.isRunning(task) else { return }
            let res = HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
            task.didReceive(res)
            task.didReceive(body)
            task.didFinish()
            self.lock.withLock { _ = self.running.remove(ObjectIdentifier(task)) }
        }
    }

    private func fail(_ task: WKURLSchemeTask, _ error: Error) {
        DispatchQueue.main.async {
            guard self.isRunning(task) else { return }
            task.didFailWithError(error)
            self.lock.withLock { _ = self.running.remove(ObjectIdentifier(task)) }
        }
    }

    private func serveFile(_ task: WKURLSchemeTask, path: String) {
        var rel = path.hasSuffix("/") ? path + "index.html" : path
        rel = String(rel.drop(while: { $0 == "/" }))
        let file = root.appendingPathComponent(rel).standardizedFileURL
        guard file.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            return finish(task, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not found".utf8))
        }
        var headers = ["Content-Type": Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream",
                       "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"]
        if file.pathExtension == "html" { headers["Content-Security-Policy"] = Self.csp }
        finish(task, status: 200, headers: headers, body: data)
    }

    /// The shared stylesheet. The last copy (or the bundled one) is served at once, so the app
    /// never waits on the network to start (the page's scripts wait for this file); the live copy
    /// is then fetched in the background and used from the next start, like the website's updates.
    private func stylesheet(_ task: WKURLSchemeTask) {
        let headers = ["Content-Type": "text/css; charset=utf-8"]
        let kept = (try? Data(contentsOf: Self.keptStylesheet)) ?? (try? Data(contentsOf: root.appendingPathComponent("shared/mini.css"))) ?? Data()
        finish(task, status: 200, headers: headers, body: kept)
        Self.refreshStylesheet()
    }

    static let keptStylesheet = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("mini.css")
    private static let refreshLock = NSLock()
    nonisolated(unsafe) private static var lastRefresh = Date.distantPast

    /// At most once an hour.
    static func refreshStylesheet() {
        let due: Bool = refreshLock.withLock {
            guard Date().timeIntervalSince(lastRefresh) > 3600 else { return false }
            lastRefresh = Date()
            return true
        }
        guard due else { return }
        var req = URLRequest(url: liveStylesheet)
        req.timeoutInterval = 15
        URLSession.shared.dataTask(with: req) { data, res, _ in
            guard let data, (res as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty,
                  String(data: data.prefix(2048), encoding: .utf8)?.contains("<html") != true else { return }
            try? data.write(to: keptStylesheet, options: .atomic)
        }.resume()
    }

    private static let forwardRequestHeaders = ["Content-Type", "Accept", "X-Chow", "If-None-Match"]
    private static let forwardResponseHeaders = ["Content-Type", "Cache-Control", "Content-Disposition", "ETag", "Retry-After", "Content-Security-Policy", "X-Content-Type-Options"]

    /// /api/v1/* goes to /api/app/v1/* with the device token.
    private func proxy(_ task: WKURLSchemeTask, path: String, query: String?) {
        guard let link else {
            return finish(task, status: 401, headers: ["Content-Type": "application/json"],
                          body: Data(#"{"error":"This device isn't linked yet","code":"device_signin"}"#.utf8))
        }
        let serverPath: String
        if path.hasPrefix("/api/v1/") { serverPath = "/api/app/v1/" + path.dropFirst("/api/v1/".count) }
        else { return finish(task, status: 404, headers: ["Content-Type": "application/json"], body: Data(#"{"error":"Not found","code":"not_found"}"#.utf8)) }

        var parts = URLComponents(url: link.server, resolvingAgainstBaseURL: false)!
        parts.percentEncodedPath = serverPath
        parts.percentEncodedQuery = query
        var req = URLRequest(url: parts.url!)
        let original = task.request
        req.httpMethod = original.httpMethod ?? "GET"
        for name in Self.forwardRequestHeaders {
            if let v = original.value(forHTTPHeaderField: name) { req.setValue(v, forHTTPHeaderField: name) }
        }
        if serverPath.hasPrefix("/api/app/") { req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization") }
        req.httpBody = original.httpBody ?? original.httpBodyStream.map(Self.readAll)
        req.timeoutInterval = 30

        URLSession.shared.dataTask(with: req) { data, res, error in
            if let error { return self.fail(task, error) }
            guard let http = res as? HTTPURLResponse else { return self.fail(task, URLError(.badServerResponse)) }
            var headers: [String: String] = [:]
            for name in Self.forwardResponseHeaders {
                if let v = http.value(forHTTPHeaderField: name) { headers[name] = v }
            }
            let body = data ?? Data()
            if http.statusCode == 401, let err = try? JSONDecoder().decode(APIError.self, from: body), err.code == "device_signin" {
                self.onSignedOut?(err.error ?? "This device was removed.")
            }
            self.finish(task, status: http.statusCode, headers: headers, body: body)
        }.resume()
    }

    private static func readAll(_ stream: InputStream) -> Data {
        var data = Data()
        stream.open()
        defer { stream.close() }
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}
