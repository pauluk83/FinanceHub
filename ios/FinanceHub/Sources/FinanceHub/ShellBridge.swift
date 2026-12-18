import Foundation
import QuickLook
import UIKit
import WebKit

/// The one bridge between the hosted FinanceHub bundle and the iPhone shell.
///
/// JavaScript calls `window.financehubShell.call(type, payload)`; every reply is
/// flattened to `{ ok: true, ... }` or `{ ok: false, error }`. The shell pushes
/// `locked` / `unlocked` events the web app listens for, so a lock clears the
/// decrypted vault session in memory immediately.
@MainActor
final class ShellBridge: NSObject, WKScriptMessageHandler, QLPreviewControllerDelegate {
    /// Where the page's resolved theme is kept for the native surfaces. The page
    /// owns the choice; this is only the copy the shell reads between loads.
    static let themeDefaultsKey = "financehub.theme"
    private static let nativeThemes: Set<String> = ["futuristic", "glass", "dark", "light", "contrast", "system"]
    static let handlerName = "financehubNative"

    private weak var webView: WKWebView?
    private let lock: AppLockModel
    /// Google's consent page runs in the system authentication sheet, not here;
    /// the shell only carries the callback back to the page.
    private let oauth = OAuthSignIn()

    /// The live bridge, so a file or quick action the system hands the app can
    /// reach the page. Both wait here until the page has loaded.
    private static weak var shared: ShellBridge?
    private static var startupFile: URL?
    private static var startupLink: URL?
    private static var startupView: String?
    private var pendingImport: [String: String]?
    private var pendingAdd: [String: String]?
    private var pendingView: String?
    private var pageReady = false
    /// Quick Look does not retain its data source, so the shell keeps it while
    /// a cost-line photo or PDF is open.
    private var previewSource: AttachmentPreviewSource?
    private weak var previewController: QLPreviewController?

    static let maxImportBytes = 12 * 1024 * 1024

    init(lock: AppLockModel) {
        self.lock = lock
        super.init()
        Self.shared = self
        if let file = Self.startupFile {
            Self.startupFile = nil
            receive(file)
        }
        if let link = Self.startupLink {
            Self.startupLink = nil
            open(link)
        }
        if let view = Self.startupView {
            Self.startupView = nil
            navigate(to: view)
        }
        lock.onLockChanged = { [weak self] locked in
            guard let self else { return }
            // Quick Look sits above the SwiftUI lock, so a locked app must also
            // close any open receipt or booking document.
            if locked { self.dismissPreview() }
            self.emit(locked ? "locked" : "unlocked", ["passphraseStored": self.lock.hasSavedPassphrase])
        }
    }

    func attach(_ webView: WKWebView) {
        self.webView = webView
    }

    // MARK: - Files and quick actions

    /// Files, Mail and other apps hand a file over well before the page can use
    /// it, so the text waits here until the web view has finished loading. A
    /// `financehub://` link is routed the same way.
    static func deliver(url: URL) {
        if url.isFileURL {
            if let shared {
                shared.receive(url)
            } else {
                startupFile = url
            }
            return
        }
        guard url.scheme?.lowercased() == "financehub" else { return }
        if let shared {
            shared.open(url)
        } else {
            startupLink = url
        }
    }

    static func requestNavigation(_ view: String) {
        if let shared {
            shared.navigate(to: view)
        } else {
            startupView = view
        }
    }

    func receive(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            emit("fileError", ["message": "That file could not be read."])
            return
        }
        guard data.count <= Self.maxImportBytes else {
            emit("fileError", ["message": "That file is larger than 12 MB. Export a shorter date range."])
            return
        }
        guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            emit("fileError", ["message": "That file has no readable text."])
            return
        }
        pendingImport = ["name": url.lastPathComponent, "text": text]
        flushImport()
    }

    /// `financehub://add?amount=4.20&note=Coffee` — the fields a Shortcuts action
    /// collected. Only known keys are forwarded and long values are trimmed; the
    /// web app validates them again before filling the form.
    func open(_ url: URL) {
        guard url.host?.lowercased() == "add" else {
            emit("linkError", ["message": "That FinanceHub link is not understood."])
            return
        }
        var fields: [String: String] = [:]
        let allowed: Set<String> = ["amount", "comments", "date", "account", "type"]
        for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
            let key = item.name == "note" ? "comments" : item.name
            let value = (item.value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard allowed.contains(key), !value.isEmpty else { continue }
            fields[key] = String(value.prefix(200))
        }
        pendingAdd = fields
        flushAdd()
    }

    private func flushAdd() {
        guard pageReady, let fields = pendingAdd, let json = Self.jsonString(fields) else { return }
        pendingAdd = nil
        evaluate("(function () { var add = \(json); window.__financehubPendingAdd = add; window.dispatchEvent(new CustomEvent('financehub:native-add', { detail: add })); })();")
    }

    func navigate(to view: String) {
        guard pageReady else {
            pendingView = view
            return
        }
        emit("navigate", ["view": view])
    }

    /// Called when the web view finishes loading, which is the first moment the
    /// page can receive a queued file or quick action.
    func pageDidLoad() {
        pageReady = true
        flushImport()
        flushAdd()
        if let view = pendingView {
            pendingView = nil
            emit("navigate", ["view": view])
        }
    }

    private func flushImport() {
        guard pageReady, let file = pendingImport, let json = Self.jsonString(file) else { return }
        pendingImport = nil
        // Park the file on the window as well as firing the event: the app collects
        // whichever arrives, and a cold start cannot miss it.
        evaluate("(function () { var file = \(json); window.__financehubPendingImport = file; window.dispatchEvent(new CustomEvent('financehub:native-file', { detail: file })); })();")
    }

    /// Runs before the page's own scripts, so `window.financehubShell` exists by
    /// the time the React app boots.
    static let bootstrapScript = #"""
    (function () {
      var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.financehubNative;
      if (!handler) { return; }
      var seq = 0;
      var pending = new Map();
      var lastActivity = 0;

      window.__financehubNativeReply = function (id, payloadText) {
        var entry = pending.get(id);
        if (!entry) { return; }
        pending.delete(id);
        clearTimeout(entry.timer);
        var payload;
        try { payload = JSON.parse(payloadText || '{}'); } catch (error) { payload = {}; }
        if (payload && payload.ok === false) {
          entry.reject(new Error(payload.error || 'The app lock could not complete.'));
        } else {
          entry.resolve(payload || {});
        }
      };

      window.__financehubNativeEvent = function (name, payloadText) {
        var detail;
        try { detail = JSON.parse(payloadText || '{}'); } catch (error) { detail = {}; }
        window.dispatchEvent(new CustomEvent('financehub:native-' + name, { detail: detail }));
      };

      window.financehubShell = {
        present: true,
        version: 1,
        post: function (type, payload) {
          handler.postMessage(Object.assign({ type: type }, payload || {}));
        },
        call: function (type, payload, timeoutMs) {
          return new Promise(function (resolve, reject) {
            var id = 'req-' + (++seq);
            var timer = setTimeout(function () {
              pending.delete(id);
              reject(new Error('The app lock did not respond.'));
            }, timeoutMs || 20000);
            pending.set(id, { resolve: resolve, reject: reject, timer: timer });
            handler.postMessage(Object.assign({ id: id, type: type }, payload || {}));
          });
        }
      };

      var events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
      var report = function () {
        var now = Date.now();
        if (now - lastActivity < 5000) { return; }
        lastActivity = now;
        handler.postMessage({ type: 'activity' });
      };
      for (var i = 0; i < events.length; i += 1) {
        window.addEventListener(events[i], report, { passive: true });
      }
      handler.postMessage({ type: 'ready' });
    })();
    """#

    /// Reports the theme **selected** in Settings (including "system"), not the
    /// resolved colour, so the shell can release its appearance override when the
    /// phone's own setting should win. Reads `data-theme-choice`, which the app
    /// writes next to the resolved `data-theme`.
    static let themeObserverScript = #"""
    (function () {
      if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.financehubNative) { return; }
      var send = function () {
        var theme = document.documentElement.getAttribute('data-theme-choice');
        // Before the app has applied the saved choice there is no theme yet;
        // keep the shell on its last known one instead of flashing the default.
        if (!theme) { return; }
        window.webkit.messageHandlers.financehubNative.postMessage({ type: 'theme', theme: theme });
      };
      send();
      new MutationObserver(send).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-choice'] });
    })();
    """#

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else { return }

        // Fire-and-forget messages have no id and never reply.
        if type == "ready" || type == "activity" || type == "theme" {
            if type == "activity" { lock.noteActivity() }
            if type == "theme", let theme = body["theme"] as? String, Self.nativeThemes.contains(theme) {
                UserDefaults.standard.set(theme, forKey: Self.themeDefaultsKey)
            }
            return
        }

        guard let id = body["id"] as? String else { return }

        switch type {
        case "status":
            reply(id, [
                "enabled": lock.enabled,
                "locked": lock.locked,
                "biometry": lock.biometry,
                "passphraseStored": lock.hasSavedPassphrase,
                "idleMinutes": idleMinutes(),
            ])

        case "setLockEnabled":
            let enabled = body["enabled"] as? Bool ?? false
            let ok = lock.setEnabled(enabled)
            reply(id, ["enabled": lock.enabled, "applied": ok], ok: ok,
                  error: ok ? nil : "The app lock needs a device passcode.")

        case "setIdleMinutes":
            let minutes = body["minutes"] as? Int ?? 5
            reply(id, ["idleMinutes": lock.setIdleMinutes(minutes)])

        case "readPassphrase":
            guard !lock.locked else {
                reply(id, [:], ok: false, error: "FinanceHub is locked.")
                return
            }
            // Normally the passphrase was read during the unlock. With the lock
            // turned off there was no unlock to read it with, so ask for the same
            // Face ID/passcode check here — once, and only because the user
            // opened the vault or its settings.
            if let passphrase = lock.unlockPassphrase {
                reply(id, ["passphrase": passphrase])
                return
            }
            guard lock.hasSavedPassphrase else {
                reply(id, ["passphrase": ""])
                return
            }
            DeviceAuth.authenticate(reason: "Unlock the FinanceHub credential vault") { [weak self] result in
                Task { @MainActor in
                    guard let self else { return }
                    switch result {
                    case .success(let context):
                        let passphrase = VaultKeychain.read(context: context) ?? ""
                        if !passphrase.isEmpty { _ = self.lock.savePassphrase(passphrase) }
                        self.reply(id, ["passphrase": passphrase])
                    case .failure:
                        self.reply(id, [:], ok: false, error: "The saved vault passphrase could not be read.")
                    }
                }
            }

        case "savePassphrase":
            let passphrase = body["passphrase"] as? String ?? ""
            let saved = lock.savePassphrase(passphrase)
            reply(id, ["stored": saved], ok: saved,
                  error: saved ? nil : "The passphrase could not be saved to the Keychain.")

        case "forgetPassphrase":
            lock.forgetPassphrase()
            reply(id, ["stored": false])

        case "saveFile":
            // Exports: CSV, JSON, XLS and ICS. Writing the text here is what stops
            // the empty file a blob download leaves behind in WKWebView.
            guard let filename = body["filename"] as? String,
                  let text = body["text"] as? String,
                  let url = writeTempFile(name: filename, data: Data(text.utf8))
            else {
                reply(id, [:], ok: false, error: "The export could not be saved.")
                return
            }
            presentShareSheet(url)
            reply(id, ["saved": true, "file": url.lastPathComponent])

        case "previewFile":
            // A stored holiday cost-line photo or PDF. Quick Look shows both
            // and offers Share, Save to Files and Print from its toolbar.
            guard let filename = body["filename"] as? String,
                  let dataUrl = body["dataUrl"] as? String,
                  let comma = dataUrl.firstIndex(of: ","),
                  dataUrl[..<comma].hasPrefix("data:"),
                  dataUrl[..<comma].contains(";base64")
            else {
                reply(id, [:], ok: false, error: "That attachment could not be opened.")
                return
            }
            let encoded = String(dataUrl[dataUrl.index(after: comma)...])
            guard let data = Data(base64Encoded: encoded), !data.isEmpty, data.count <= 4 * 1024 * 1024,
                  let url = writeTempFile(name: filename, data: data)
            else {
                reply(id, [:], ok: false, error: "That attachment could not be opened.")
                return
            }
            guard let host = topViewController else {
                reply(id, [:], ok: false, error: "FinanceHub could not open the attachment.")
                return
            }
            let source = AttachmentPreviewSource(url: url)
            let preview = QLPreviewController()
            preview.dataSource = source
            preview.delegate = self
            previewSource = source
            previewController = preview
            host.present(preview, animated: true)
            reply(id, ["shown": true, "file": url.lastPathComponent])

        case "print":
            guard let html = body["html"] as? String else {
                reply(id, [:], ok: false, error: "The report had no content.")
                return
            }
            let filename = body["filename"] as? String ?? "financehub-report.pdf"
            HtmlPdfRenderer.render(html) { [weak self] data in
                Task { @MainActor in
                    guard let self else { return }
                    guard let data, let url = self.writeTempFile(name: filename, data: data) else {
                        self.reply(id, [:], ok: false, error: "The PDF could not be created.")
                        return
                    }
                    self.presentShareSheet(url)
                    self.reply(id, ["saved": true, "file": url.lastPathComponent])
                }
            }

        case "oauth":
            guard let authorize = body["url"] as? String else {
                reply(id, [:], ok: false, error: "Google sign-in did not start.")
                return
            }
            oauth.start(authorizeURL: authorize) { [weak self] result in
                guard let self else { return }
                switch result {
                case .success(let callback):
                    self.reply(id, ["callbackUrl": callback.absoluteString])
                case .failure(let error):
                    self.reply(id, [:], ok: false, error: error.localizedDescription)
                }
            }

        case "lock":
            lock.lockNow()
            reply(id, ["locked": lock.locked])

        case "keypad":
            // A one-handed amount pad, so an entry does not depend on the
            // system keyboard's missing Done key. A cancel is not an error.
            presentKeypad(initial: body["value"] as? String ?? "") { [weak self] value in
                Task { @MainActor in
                    guard let self else { return }
                    if let value {
                        self.reply(id, ["value": value])
                    } else {
                        self.reply(id, ["cancelled": true])
                    }
                }
            }

        case "scanReceipt":
            scanReceipt { [weak self] reading, cancelled, problem in
                Task { @MainActor in
                    guard let self else { return }
                    if cancelled {
                        self.reply(id, ["cancelled": true])
                        return
                    }
                    guard let reading else {
                        self.reply(id, [:], ok: false, error: problem ?? "The receipt was not read.")
                        return
                    }
                    self.reply(id, [
                        "amount": reading.amount,
                        "date": reading.date,
                        "merchant": reading.merchant,
                    ])
                }
            }

        case "notificationsStatus":
            Task { @MainActor [weak self] in
                guard let self else { return }
                let status = await LocalNotifications.shared.status()
                self.reply(id, ["granted": status.granted, "scheduled": status.scheduled])
            }

        case "syncNotifications":
            // The page sends the whole set it wants shown; an unreadable entry is
            // dropped, and iOS holds the rest. Permission is asked for on the first
            // set that has an alert to place, not on an empty one.
            let alerts = (body["items"] as? [[String: Any]] ?? []).compactMap(LocalAlert.init(json:))
            Task { @MainActor [weak self] in
                guard let self else { return }
                let result = await LocalNotifications.shared.replace(with: alerts)
                self.reply(id, ["granted": result.granted, "scheduled": result.scheduled])
            }

        default:
            reply(id, [:], ok: false, error: "Unknown FinanceHub shell request.")
        }
    }

    // MARK: - Attachment preview

    private func dismissPreview() {
        guard let preview = previewController else { return }
        preview.dismiss(animated: false)
        previewController = nil
        cleanupPreviewFile()
    }

    nonisolated func previewControllerDidDismiss(_ controller: QLPreviewController) {
        Task { @MainActor [weak self] in
            self?.previewController = nil
            self?.cleanupPreviewFile()
        }
    }

    private func cleanupPreviewFile() {
        if let url = previewSource?.url {
            try? FileManager.default.removeItem(at: url)
        }
        previewSource = nil
    }

    // MARK: - Amount pad and receipt scan

    private func presentKeypad(initial: String, completion: @escaping (String?) -> Void) {
        guard let host = topViewController else {
            completion(nil)
            return
        }
        host.present(AmountKeypadViewController(initial: initial, completion: completion), animated: true)
    }

    private func scanReceipt(completion: @escaping (ReceiptReading?, Bool, String?) -> Void) {
        guard let host = topViewController else {
            completion(nil, false, "FinanceHub could not open the camera.")
            return
        }
        let scanner = ReceiptScanner { reading, cancelled in
            completion(reading, cancelled, reading == nil && !cancelled ? "The slip could not be read." : nil)
        }
        if !scanner.start(from: host) {
            completion(nil, false, "This device cannot scan documents.")
        }
    }

    private var topViewController: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
        guard var controller = (scene?.keyWindow ?? scene?.windows.first(where: { $0.isKeyWindow }))?.rootViewController else {
            return nil
        }
        while let presented = controller.presentedViewController, !presented.isBeingDismissed {
            controller = presented
        }
        return controller
    }

    private func writeTempFile(name: String, data: Data) -> URL? {
        let cleaned = name
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: "\\", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let file = FileManager.default.temporaryDirectory
            .appendingPathComponent(cleaned.isEmpty ? "financehub-export" : cleaned)
        do {
            try data.write(to: file, options: .atomic)
            return file
        } catch {
            return nil
        }
    }

    /// The share sheet is how Files, AirDrop, Mail and Print are reached from a
    /// WKWebView, which has neither a download manager nor a print dialog.
    private func presentShareSheet(_ url: URL) {
        guard let top = topViewController else { return }
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = controller.popoverPresentationController {
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        top.present(controller, animated: true)
    }

    private func idleMinutes() -> Int {
        UserDefaults.standard.object(forKey: "financehub.lock.idleMinutes") as? Int ?? 5
    }

    private func reply(
        _ id: String,
        _ payload: [String: Any],
        ok: Bool = true,
        error: String? = nil
    ) {
        var merged = payload
        merged["ok"] = ok
        if let error { merged["error"] = error }
        guard let json = Self.jsonString(merged) else { return }
        evaluate("window.__financehubNativeReply && window.__financehubNativeReply(\(Self.quoted(id)), \(Self.quoted(json)))")
    }

    private func emit(_ name: String, _ payload: [String: Any]) {
        guard let json = Self.jsonString(payload) else { return }
        evaluate("window.__financehubNativeEvent && window.__financehubNativeEvent(\(Self.quoted(name)), \(Self.quoted(json)))")
    }

    private func evaluate(_ script: String) {
        guard let webView else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    private static func jsonString(_ value: [String: Any]) -> String? {
        guard JSONSerialization.isValidJSONObject(value),
              let data = try? JSONSerialization.data(withJSONObject: value)
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// JSON-encode a Swift string so it is safe to drop into a script as a
    /// JavaScript literal.
    static func quoted(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8)
        else { return "\"\"" }
        // `["…"]` → `"…"`
        return String(json.dropFirst().dropLast())
    }
}

/// One-file data source for Quick Look, used by the holiday attachment preview.
private final class AttachmentPreviewSource: NSObject, QLPreviewControllerDataSource {
    let url: URL

    init(url: URL) {
        self.url = url
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        url as NSURL
    }
}
