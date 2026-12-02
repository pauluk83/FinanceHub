import SwiftUI

enum LoadState: Equatable {
    case loading
    case ready
    case failed(String)
}

struct RootView: View {
    @State private var loadState: LoadState = .loading
    @State private var attempt = UUID()

    var body: some View {
        ZStack {
            FinanceWebView(url: AppConfig.webAppURL, loadState: $loadState)
                .id(attempt)
                .ignoresSafeArea(edges: .bottom)

            switch loadState {
            case .loading:
                LoadingView()
            case .failed(let message):
                OfflineView(message: message) {
                    loadState = .loading
                    attempt = UUID()
                }
            case .ready:
                EmptyView()
            }
        }
        .background(Color(red: 0.04, green: 0.05, blue: 0.07))
        .preferredColorScheme(.dark)
    }
}

private struct LoadingView: View {
    var body: some View {
        VStack(spacing: 18) {
            Text("FinanceHub")
                .font(.system(size: 30, weight: .semibold, design: .rounded))
                .foregroundStyle(.white)
            ProgressView()
                .tint(.white.opacity(0.8))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(red: 0.04, green: 0.05, blue: 0.07))
    }
}

private struct OfflineView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 34, weight: .light))
                .foregroundStyle(.white.opacity(0.85))
            Text("Can't reach FinanceHub")
                .font(.headline)
                .foregroundStyle(.white)
            Text(message)
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(.white.opacity(0.6))
                .padding(.horizontal, 32)
            Button("Try again", action: retry)
                .buttonStyle(.borderedProminent)
                .tint(.teal)
                .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(red: 0.04, green: 0.05, blue: 0.07))
    }
}
