import SwiftUI
import UIKit
import WebKit

/// Hosts the hosted FinanceHub bundle. Sign-in, sync and the ledger itself stay
/// in the web app, so the iPhone reads the same budget as the Windows app.
struct FinanceWebView: UIViewRepresentable {
    let url: URL
    /// The local server's per-launch secret, handed to the page so its banking
    /// calls can be told apart from any other app on the phone.
    let localToken: String
    @Binding var loadState: LoadState
    let lock: AppLockModel

    func makeCoordinator() -> Coordinator {
        Coordinator(loadState: $loadState, homeURL: url, lock: lock)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        // Pinch-to-zoom stays available even if the page's viewport would cap it,
        // so text that has been scaled up can always be read.
        configuration.ignoresViewportScaleLimits = true

        let bridge = context.coordinator.bridge
        configuration.userContentController.add(bridge, name: ShellBridge.handlerName)
        let bootstrap = localToken.isEmpty
            ? ShellBridge.bootstrapScript
            : "window.__financehubLocalToken = \(ShellBridge.quoted(localToken));\n" + ShellBridge.bootstrapScript
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: bootstrap,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // A row wider than the phone can be dragged sideways instead of clipped.
        webView.scrollView.alwaysBounceHorizontal = true
        webView.scrollView.showsHorizontalScrollIndicator = true
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1)

        let refresh = UIRefreshControl()
        refresh.tintColor = .white
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pullToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        // Follow the iPhone's text-size setting: page zoom uses the user's Dynamic
        // Type multiplier, so bigger system text enlarges the whole page — icons
        // and tap targets included — not just text with no explicit size.
        FinanceWebView.applyTextScale(to: webView)
        webView.registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: WKWebView, _) in
            FinanceWebView.applyTextScale(to: view)
        }

        context.coordinator.webView = webView
        bridge.attach(webView)
        // Ignore anything WebKit cached earlier: a new bundle must load, not the
        // copy from a previous install of the app.
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60))
        return webView
    }

    /// The page already scales its own type by screen width; this adds the system
    /// setting on top, capped so the layout stays usable at the largest sizes.
    private static func applyTextScale(to webView: WKWebView) {
        let scaled = UIFontMetrics.default.scaledValue(for: 1)
        webView.pageZoom = min(1.6, max(1, scaled))
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let loadState: Binding<LoadState>
        private let homeURL: URL
        let bridge: ShellBridge
        weak var webView: WKWebView?

        init(loadState: Binding<LoadState>, homeURL: URL, lock: AppLockModel) {
            self.loadState = loadState
            self.homeURL = homeURL
            self.bridge = ShellBridge(lock: lock)
        }

        @objc func pullToRefresh() {
            webView?.reload()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
            loadState.wrappedValue = .ready
            // A shared CSV or a quick action can arrive before the page is ready.
            bridge.pageDidLoad()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(error)
        }

        /// A tap on a genuinely external link (GitHub release, legal pages) leaves the
        /// app; in-app navigation, including the Supabase sign-in redirect, stays put.
        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            if navigationAction.navigationType == .linkActivated,
               url.scheme == "https",
               !AppConfig.isInternal(url),
               UIApplication.shared.canOpenURL(url) {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        /// `target="_blank"` links (the installer download, external docs) have no window
        /// to open in a web view, so hand them to Safari instead of dropping the tap.
        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url,
               url.scheme == "https",
               UIApplication.shared.canOpenURL(url) {
                UIApplication.shared.open(url)
            }
            return nil
        }

        private func failed(_ error: Error) {
            webView?.scrollView.refreshControl?.endRefreshing()
            let nsError = error as NSError
            guard nsError.code != NSURLErrorCancelled else { return }
            loadState.wrappedValue = .failed(nsError.localizedDescription)
        }
    }
}
