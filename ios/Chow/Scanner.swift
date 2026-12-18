import SwiftUI
import VisionKit
import Vision
import PassKit
import LocalAuthentication

/// Card tools for the web app: scan a card's barcode with the camera (VisionKit) and add a
/// card's signed pass to Apple Wallet (the cards themselves are in CardStore). The page asks with
/// window.webkit.messageHandlers.chow.postMessage({ type: "scan" }) and gets the answer
/// through window.chowScanned({ value, type }).
@MainActor
enum CardTools {
    /// The web app's barcode names for what VisionKit reads. Anything else is shown as
    /// Code 128, which Wallet and most shop scanners read.
    static func kind(_ s: VNBarcodeSymbology) -> String {
        switch s {
        case .ean13: return "ean13"
        case .qr: return "qr"
        case .pdf417: return "pdf417"
        case .aztec: return "aztec"
        default: return "code128"
        }
    }

    static var canScan: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var top = scenes.flatMap(\.windows).first(where: \.isKeyWindow)?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    static func scan(_ done: @escaping (_ value: String?, _ type: String?) -> Void) {
        guard canScan, let top = topController() else {
            let alert = UIAlertController(title: "Can't scan here", message: "This iPhone's camera can't read barcodes right now. Type the card number instead.", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done(nil, nil) })
            topController()?.present(alert, animated: true)
            return
        }
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode()], qualityLevel: .accurate,
            isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        let delegate = ScanDelegate { value, type in
            scanner.stopScanning()
            scanner.dismiss(animated: true)
            done(value, type)
        }
        scanner.delegate = delegate
        objc_setAssociatedObject(scanner, &ScanDelegate.key, delegate, .OBJC_ASSOCIATION_RETAIN)
        let nav = UINavigationController(rootViewController: scanner)
        scanner.navigationItem.title = "Scan the card"
        scanner.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { _ in
            scanner.stopScanning()
            nav.dismiss(animated: true)
            done(nil, nil)
        })
        top.present(nav, animated: true) { try? scanner.startScanning() }
    }

    /// Face ID (or the passcode) before showing a card's PIN or password.
    static func unlock(_ reason: String, _ done: @escaping @MainActor @Sendable (Bool) -> Void) {
        let ctx = LAContext()
        ctx.localizedFallbackTitle = "Use Passcode"
        var err: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else { done(false); return }
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            Task { @MainActor in done(ok) }
        }
    }

    /// Signs several cards' passes (one request each, nothing saved on the server) and shows
    /// one Wallet sheet to add them all. done(count added to the sheet).
    static func addPasses(cards: [[String: Any]], link: PairLink, _ done: @escaping @MainActor @Sendable (Int) -> Void) {
        Task { @MainActor in
            var passes: [PKPass] = []
            var problem: String?
            for card in cards {
                var parts = URLComponents(url: link.server, resolvingAgainstBaseURL: false)!
                parts.percentEncodedPath = "/api/app/v1/cards/pass"
                var req = URLRequest(url: parts.url!)
                req.httpMethod = "POST"
                req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
                req.setValue("1", forHTTPHeaderField: "X-Chow")
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try? JSONSerialization.data(withJSONObject: ["card": card])
                guard let (data, res) = try? await URLSession.shared.data(for: req) else { problem = "Satchel couldn't be reached."; continue }
                if (res as? HTTPURLResponse)?.statusCode == 200, let pass = try? PKPass(data: data) { passes.append(pass) }
                else { problem = (try? JSONDecoder().decode(APIError.self, from: data))?.error ?? "A pass couldn't be made." }
            }
            guard !passes.isEmpty, let sheet = PKAddPassesViewController(passes: passes) else {
                let alert = UIAlertController(title: "Apple Wallet", message: problem ?? "No passes to add.", preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                topController()?.present(alert, animated: true)
                done(0)
                return
            }
            topController()?.present(sheet, animated: true)
            done(passes.count)
        }
    }

    /// Sends the card to the server to be signed (it isn't saved there) and shows Wallet's
    /// "Add" sheet. Adding it again replaces the copy in Wallet.
    static func addPass(card: [String: Any], link: PairLink) {
        var parts = URLComponents(url: link.server, resolvingAgainstBaseURL: false)!
        parts.percentEncodedPath = "/api/app/v1/cards/pass"
        var req = URLRequest(url: parts.url!)
        req.httpMethod = "POST"
        req.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
        req.setValue("1", forHTTPHeaderField: "X-Chow")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["card": card])
        URLSession.shared.dataTask(with: req) { data, res, _ in
            Task { @MainActor in
                let ok = (res as? HTTPURLResponse)?.statusCode == 200
                guard ok, let data, let pass = try? PKPass(data: data), let sheet = PKAddPassesViewController(pass: pass) else {
                    let msg = data.flatMap { try? JSONDecoder().decode(APIError.self, from: $0) }?.error ?? "The pass couldn't be made."
                    let alert = UIAlertController(title: "Apple Wallet", message: msg, preferredStyle: .alert)
                    alert.addAction(UIAlertAction(title: "OK", style: .default))
                    topController()?.present(alert, animated: true)
                    return
                }
                topController()?.present(sheet, animated: true)
            }
        }.resume()
    }
}

private final class ScanDelegate: NSObject, DataScannerViewControllerDelegate {
    nonisolated(unsafe) static var key = 0
    let found: (String?, String?) -> Void
    private var sent = false
    init(found: @escaping (String?, String?) -> Void) { self.found = found }

    func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
        guard !sent else { return }
        for item in items {
            if case .barcode(let code) = item, let value = code.payloadStringValue, !value.isEmpty {
                sent = true
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                found(value, CardTools.kind(code.observation.symbology))
                return
            }
        }
    }
}
