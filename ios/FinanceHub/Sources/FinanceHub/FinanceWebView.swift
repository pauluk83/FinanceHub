import SwiftUI
import UIKit
import WebKit

/// WebKit can hand the page a layout viewport larger than the view it paints in
/// (the phone's safe-area insets get added to it), so a shell sized from the
/// page's own viewport ran its bottom row — the tab bar — below the screen edge
/// and its right-hand cards past the side. The view's size is the truth the page
/// needs, so this republishes it whenever the view is laid out.
final class ShellWebView: WKWebView {
    private var published: CGSize = .zero

    func publishLayout() {
        let size = bounds.size
        guard size.width > 0, size.height > 0 else { return }
        let zoom = pageZoom > 0 ? pageZoom : 1
        let css = CGSize(width: size.width / zoom, height: size.height / zoom)
        guard css != published else { return }
        published = css
        evaluateJavaScript(
            "window.__financeHubViewSize = { w: \(Double(css.width)), h: \(Double(css.height)) }; "
            + "window.dispatchEvent(new Event('resize'));"
        )
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        publishLayout()
    }
}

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
        // The page needs the page zoom before it lays out: WebKit draws at that
        // scale without shrinking the layout viewport, so the shell divides by
        // it to keep the tab bar and the right-hand edge on the screen.
        let bootstrap = (localToken.isEmpty
            ? ""
            : "window.__financehubLocalToken = \(ShellBridge.quoted(localToken));\n")
            + "window.__financeHubPageZoom = \(FinanceWebView.textScale);\n"
            + ShellBridge.bootstrapScript
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: bootstrap,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: ShellBridge.themeObserverScript,
                injectionTime: .atDocumentEnd,
                forMainFrameOnly: true
            )
        )

        let webView = ShellWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // The page scrolls inside its own content pane, so the web view itself
        // holds no scrollable area. Letting it bounce sideways let a drag shift
        // the whole shell — tab bar included — into the margin beside the app.
        webView.scrollView.alwaysBounceHorizontal = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.isOpaque = false
        // Let the adaptive root show through the moments before the page paints.
        webView.backgroundColor = .clear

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
        context.coordinator.observeKeyboard(webView)
        bridge.attach(webView)
        // Ignore anything WebKit cached earlier: a new bundle must load, not the
        // copy from a previous install of the app.
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60))
        return webView
    }

    /// The page already scales its own type by screen width; this adds the system
    /// setting on top, capped so the layout stays usable at the largest sizes.
    private static func applyTextScale(to webView: WKWebView) {
        let scale = textScale
        webView.pageZoom = scale
        // The page sizes its shell from this zoom, so a text-size change while the
        // app is open has to be handed over and measured again.
        webView.evaluateJavaScript(
            "window.__financeHubPageZoom = \(scale); window.dispatchEvent(new Event('resize'));"
        )
        (webView as? ShellWebView)?.publishLayout()
    }

    /// The Dynamic Type multiplier, capped so the layout stays usable.
    private static var textScale: CGFloat {
        min(1.6, max(1, UIFontMetrics.default.scaledValue(for: 1)))
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let loadState: Binding<LoadState>
        private let homeURL: URL
        let bridge: ShellBridge
        weak var webView: WKWebView?
        private var keyboardObserver: NSObjectProtocol?

        init(loadState: Binding<LoadState>, homeURL: URL, lock: AppLockModel) {
            self.loadState = loadState
            self.homeURL = homeURL
            self.bridge = ShellBridge(lock: lock)
        }

        /// The keyboard insets the web view to keep a focused field visible, and
        /// the page can stay scrolled up by that inset after it closes — which
        /// leaves the bottom tab bar below the screen. The page is never meant
        /// to scroll as a document, so put it back at the top-left once the
        /// keyboard has gone. A pinch-zoomed page keeps its own offset.
        func observeKeyboard(_ webView: WKWebView) {
            keyboardObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillHideNotification,
                object: nil,
                queue: .main
            ) { [weak webView] _ in
                guard let scrollView = webView?.scrollView, scrollView.zoomScale <= 1.01 else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    scrollView.setContentOffset(.zero, animated: false)
                }
            }
        }

        deinit {
            if let keyboardObserver { NotificationCenter.default.removeObserver(keyboardObserver) }
        }

        /// A pull reloads the page, which throws away anything half-typed. Ask
        /// the page first: a focused field means a form is being filled in, so
        /// the pull is cancelled and the field keeps its text.
        @objc func pullToRefresh() {
            guard let webView else { return }
            webView.evaluateJavaScript(
                "document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)"
            ) { [weak webView] result, _ in
                guard let webView else { return }
                if (result as? Bool) == true {
                    webView.scrollView.refreshControl?.endRefreshing()
                } else {
                    webView.reload()
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
            loadState.wrappedValue = .ready
            // The first layout happened before the page loaded, so hand the size
            // to the document that is actually running now.
            (webView as? ShellWebView)?.publishLayout()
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

        // MARK: - JavaScript dialogs
        //
        // A WKWebView has no panel of its own. With a `uiDelegate` set but these
        // methods missing, `confirm()` answers false immediately, `alert()` is
        // silent and `prompt()` gives nil — so every "are you sure?" in the page
        // (delete a transaction, remove the lock, discard a local budget) did
        // nothing at all on iPhone. Present the real thing instead.

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            let alert = UIAlertController(title: webView.title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            if !present(alert) { completionHandler() }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            let alert = UIAlertController(title: webView.title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            if !present(alert) { completionHandler(false) }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (String?) -> Void
        ) {
            let alert = UIAlertController(title: webView.title, message: prompt, preferredStyle: .alert)
            alert.addTextField { field in field.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text ?? "")
            })
            if !present(alert) { completionHandler(nil) }
        }

        /// Presents over whatever is already on screen. Answers false when there
        /// is no window yet, so the page is not left waiting on a dialog that can
        /// never appear.
        private func present(_ alert: UIAlertController) -> Bool {
            guard let host = topViewController else { return false }
            host.present(alert, animated: true)
            return true
        }

        private var topViewController: UIViewController? {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
            guard var controller = (scene?.keyWindow ?? scene?.windows.first)?.rootViewController else {
                return nil
            }
            while let presented = controller.presentedViewController, !presented.isBeingDismissed {
                controller = presented
            }
            return controller
        }

        private func failed(_ error: Error) {
            webView?.scrollView.refreshControl?.endRefreshing()
            let nsError = error as NSError
            guard nsError.code != NSURLErrorCancelled else { return }
            loadState.wrappedValue = .failed(nsError.localizedDescription)
        }
    }
}
