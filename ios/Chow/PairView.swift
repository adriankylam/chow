import SwiftUI
import VisionKit

/// First run (or after the device was removed): link this iPhone to Chow with the code from
/// Settings on the web.
struct PairView: View {
    @EnvironmentObject private var session: Session
    @State private var scanning = false
    @State private var code = ""
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Image("Logo")
                        .resizable().frame(width: 88, height: 88)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .frame(maxWidth: .infinity)
                        .accessibilityHidden(true)
                    Text("Link this iPhone").font(.largeTitle.bold())
                    Text("On a computer, open Satchel, go to **Settings**, then **Phones**, and choose **Link a phone**. Then scan the code it shows.")
                        .foregroundStyle(.secondary)
                    if let notice = session.notice {
                        Label(notice, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    }
                    Button {
                        problem = nil
                        scanning = true
                    } label: {
                        Label("Scan link code", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(!ScannerView.isAvailable)

                    VStack(alignment: .leading, spacing: 8) {
                        Text("Or paste the code").font(.headline)
                        TextField("chow://pair?…", text: $code, axis: .vertical)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.system(.footnote, design: .monospaced))
                            .padding(10)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                        Button("Link") { link(code) }
                            .buttonStyle(.bordered)
                            .disabled(code.isEmpty)
                    }
                    if let problem {
                        Text(problem).foregroundStyle(.red)
                    }
                }
                .padding(24)
            }
            .sheet(isPresented: $scanning) {
                ScannerView { text in
                    scanning = false
                    link(text)
                }
                .ignoresSafeArea()
            }
        }
    }

    private func link(_ text: String) {
        if !session.pair(with: text) {
            problem = "That isn't a Satchel link code. Make a new one in Settings on the web."
        }
    }
}

/// The camera, looking for a QR code.
struct ScannerView: UIViewControllerRepresentable {
    let found: (String) -> Void

    static var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced, isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {
        if !vc.isScanning { try? vc.startScanning() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        private var done = false
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let code) = item, let text = code.payloadStringValue, !done, PairLink.parse(text) != nil {
                    done = true
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    found(text)
                }
            }
        }
    }
}
