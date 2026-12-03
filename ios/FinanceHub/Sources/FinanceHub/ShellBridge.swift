import Foundation
import UIKit
import WebKit

/// The one bridge between the hosted FinanceHub bundle and the iPhone shell.
///
/// JavaScript calls `window.financehubShell.call(type, payload)`; every reply is
/// flattened to `{ ok: true, ... }` or `{ ok: false, error }`. The shell pushes
/// `locked` / `unlocked` events the web app listens for, so a lock clears the
/// decrypted vault session in memory immediately.
@MainActor
final class ShellBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "financehubNative"

    private weak var webView: WKWebView?
    private let lock: AppLockModel

    init(lock: AppLockModel) {
        self.lock = lock
        super.init()
        lock.onLockChanged = { [weak self] locked in
            self?.emit(locked ? "locked" : "unlocked", ["passphraseStored": self?.lock.hasSavedPassphrase ?? false])
        }
    }

    func attach(_ webView: WKWebView) {
        self.webView = webView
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

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else { return }

        // Fire-and-forget messages have no id and never reply.
        if type == "ready" || type == "activity" {
            if type == "activity" { lock.noteActivity() }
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

        case "lock":
            lock.lockNow()
            reply(id, ["locked": lock.locked])

        default:
            reply(id, [:], ok: false, error: "Unknown FinanceHub shell request.")
        }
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
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
        guard let root = scene?.keyWindow?.rootViewController
            ?? scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
        else { return }
        var top = root
        while let presented = top.presentedViewController { top = presented }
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
    private static func quoted(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8)
        else { return "\"\"" }
        // `["…"]` → `"…"`
        return String(json.dropFirst().dropLast())
    }
}
