import SwiftUI

enum LoadState: Equatable {
    case loading
    case ready
    case failed(String)
}

struct RootView: View {
    @StateObject private var lock = AppLockModel()
    @Environment(\.scenePhase) private var scenePhase
    /// Written by the theme observer in the web view, so the lock/loading/offline
    /// screens and the status bar agree with the theme chosen in Settings.
    @AppStorage(ShellBridge.themeDefaultsKey) private var nativeTheme = "glass"
    @State private var webURL: URL?
    @State private var server: LocalWebServer?
    @State private var localToken = ""
    @State private var loadState: LoadState = .loading
    @State private var attempt = UUID()

    var body: some View {
        ZStack {
            if let webURL {
                FinanceWebView(url: webURL, localToken: localToken, loadState: $loadState, lock: lock)
                    .id(attempt)
                    // Full-bleed, like a native app: the page paints the status
                    // bar and home-indicator areas, and its CSS reserves the
                    // matching safe-area insets.
                    .ignoresSafeArea()
            } else {
                LoadingView()
            }

            switch loadState {
            case .loading, .ready:
                EmptyView()
            case .failed(let message):
                OfflineView(message: message) {
                    loadState = .loading
                    attempt = UUID()
                }
            }

            if lock.locked {
                LockScreen(lock: lock)
                    .transition(.opacity)
            }
        }
        .background(Color(uiColor: .systemBackground))
        .preferredColorScheme(preferredScheme)
        .task { startBundledApp() }
        // A CSV opened from Files or sent from another app's share sheet arrives
        // here; the bridge reads it and passes the text to the import flow.
        .onOpenURL { url in ShellBridge.deliver(url: url) }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: lock.didEnterBackground()
            case .active: lock.didBecomeActive()
            default: break
            }
        }
    }

    /// Light follows the page's light theme; Follow system defers to the phone;
    /// glass, dark and contrast are all dark surfaces.
    private var preferredScheme: ColorScheme? {
        switch nativeTheme {
        case "light": return .light
        case "system": return nil
        default: return .dark
        }
    }

    /// The app ships its own copy of the web build and serves it from the phone.
    /// If that copy is missing (a checkout without `npm run bundle:ios`), fall back
    /// to the hosted bundle so the app is still usable rather than blank.
    private func startBundledApp() {
        guard webURL == nil, server == nil else { return }
        // A previous install may have cached the old bundle in WebKit's store.
        URLCache.shared.removeAllCachedResponses()
        var started: LocalWebServer?
        started = LocalWebServer.start { result in
            switch result {
            case .success(let url):
                // The page needs the server's secret before it loads, so it can
                // use the local banking routes and nothing else can.
                localToken = started?.clientToken ?? ""
                webURL = url
            case .failure(let error):
                print("FinanceHub: bundled web build unavailable — \(error.localizedDescription)")
                localToken = ""
                webURL = AppConfig.hostedURL
            }
        }
        server = started
    }
}

private struct LockScreen: View {
    @ObservedObject var lock: AppLockModel

    private var actionLabel: String {
        switch lock.biometry {
        case "face": return "Unlock with Face ID"
        case "touch": return "Unlock with Touch ID"
        default: return "Unlock with Passcode"
        }
    }

    private var mark: String {
        lock.biometry == "face" ? "faceid" : "lock.fill"
    }

    var body: some View {
        ZStack {
            GlassBackdrop()
            GlassCard {
                VStack(spacing: 14) {
                    Image(systemName: mark)
                        .font(.system(size: 42, weight: .light))
                        .foregroundStyle(.primary.opacity(0.9))
                    Text("FinanceHub is locked")
                        .font(.system(size: 22, weight: .semibold, design: .rounded))
                        .foregroundStyle(.primary)
                    Text("Unlock to open the budget, the credential vault and the AI section.")
                        .font(.footnote)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.secondary)

                    if let error = lock.error {
                        Text(error)
                            .font(.footnote)
                            .multilineTextAlignment(.center)
                            .foregroundStyle(.red)
                    }

                    Button(action: lock.unlock) {
                        HStack(spacing: 8) {
                            if lock.busy {
                                ProgressView().tint(.black)
                            } else {
                                Image(systemName: mark)
                            }
                            Text(lock.busy ? "Waiting for authentication…" : actionLabel)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .financeProminentButton()
                    .tint(.teal)
                    .disabled(lock.busy)
                    .padding(.top, 4)

                    if lock.hasSavedPassphrase {
                        Text("The credential vault unlocks with the same check.")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 420)
        }
        .onAppear { lock.unlock() }
    }
}

private struct LoadingView: View {
    var body: some View {
        ZStack {
            GlassBackdrop()
            GlassCard {
                VStack(spacing: 16) {
                    Text("FinanceHub")
                        .font(.system(size: 30, weight: .semibold, design: .rounded))
                        .foregroundStyle(.primary)
                    ProgressView()
                        .tint(.secondary)
                }
            }
            .padding(.horizontal, 32)
            .frame(maxWidth: 360)
        }
    }
}

private struct OfflineView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        ZStack {
            GlassBackdrop()
            GlassCard {
                VStack(spacing: 14) {
                    Image(systemName: "wifi.exclamationmark")
                        .font(.system(size: 34, weight: .light))
                        .foregroundStyle(.primary.opacity(0.9))
                    Text("Can't reach FinanceHub")
                        .font(.headline)
                        .foregroundStyle(.primary)
                    Text(message)
                        .font(.footnote)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.secondary)
                    Button("Try again", action: retry)
                        .financeProminentButton()
                        .tint(.teal)
                        .padding(.top, 4)
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 420)
        }
    }
}
