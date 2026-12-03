import UIKit
import WebKit

/// Turns the HTML that `printHtml` builds into a real PDF.
///
/// `window.print()` does nothing inside WKWebView, so the shell renders the same
/// document offscreen at A4 width and captures the full page height. The result
/// is handed back as `Data`, which the bridge writes to a file and shares — that
/// is what makes "print / save as PDF" produce a file with content on iPhone.
final class HtmlPdfRenderer: NSObject, WKNavigationDelegate {
    private var webView: WKWebView?
    private var completion: ((Data?) -> Void)?
    /// Keeps the renderer alive until the PDF is captured.
    private var selfRetain: HtmlPdfRenderer?

    static func render(_ html: String, completion: @escaping (Data?) -> Void) {
        let renderer = HtmlPdfRenderer()
        renderer.start(html, completion: completion)
    }

    private func start(_ html: String, completion: @escaping (Data?) -> Void) {
        selfRetain = self
        self.completion = completion

        // A4 at 72 dpi: the same width the browser print view assumes.
        let configuration = WKWebViewConfiguration()
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 595, height: 842), configuration: configuration)
        webView.navigationDelegate = self
        self.webView = webView
        webView.loadHTMLString(html, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // Let layout settle so scrollView.contentSize covers the whole report.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self, let webView = self.webView else { return }
            let height = max(842, webView.scrollView.contentSize.height)
            let pdf = WKPDFConfiguration()
            pdf.rect = CGRect(x: 0, y: 0, width: webView.bounds.width, height: height)
            webView.createPDF(configuration: pdf) { result in
                switch result {
                case .success(let data): self.finish(data)
                case .failure: self.finish(nil)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish(nil)
    }

    private func finish(_ data: Data?) {
        let callback = completion
        completion = nil
        webView = nil
        selfRetain = nil
        DispatchQueue.main.async {
            callback?(data)
        }
    }
}
