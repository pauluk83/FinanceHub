import Foundation
import Network

/// Serves the web build bundled inside the app, from the phone itself.
///
/// A loopback HTTP origin is deliberate. `file://` and custom URL schemes are not
/// secure contexts in WKWebView, and the app needs one for WebCrypto (the vault),
/// IndexedDB and service workers. `127.0.0.1` is treated
/// as a secure context, so the bundled copy keeps exactly the storage and crypto
/// behaviour of the hosted build — with no network needed to open the app.
///
/// The port is fixed so the origin is stable across launches (Supabase redirect
/// URLs and local storage both depend on the origin). If another process on the
/// phone holds it, the server falls back to an arbitrary port rather than failing
/// to open the app.
final class LocalWebServer {
    static let preferredPort: UInt16 = 51873

    private let listener: NWListener
    private let root: URL
    private let queue = DispatchQueue(label: "uk.financehub.app.web-server")

    /// A secret for this launch only. The page gets it from the shell, and the
    /// `/starling/` and `/api/ai/` routes refuse anything else, so another app on
    /// the phone can reach the port but not the bank or AI calls.
    let clientToken = UUID().uuidString
    private var completion: ((Result<URL, Error>) -> Void)?

    private init(listener: NWListener, root: URL, completion: @escaping (Result<URL, Error>) -> Void) {
        self.listener = listener
        self.root = root
        self.completion = completion
    }

    enum ServerError: LocalizedError {
        case missingBundle
        case noPort

        var errorDescription: String? {
            switch self {
            case .missingBundle: return "The FinanceHub web bundle is missing from the app."
            case .noPort: return "The local server could not open a port."
            }
        }
    }

    /// Starts the server and hands back the origin to load. Must be called on the
    /// main thread; the URL arrives asynchronously once the listener is ready.
    static func start(completion: @escaping (Result<URL, Error>) -> Void) -> LocalWebServer? {
        let bundleRoot = Bundle.module.url(forResource: "web", withExtension: nil)
            ?? Bundle.main.url(forResource: "web", withExtension: nil, subdirectory: "Resources")
        guard let root = bundleRoot else {
            completion(.failure(ServerError.missingBundle))
            return nil
        }
        return launch(root: root, port: preferredPort, retryOnBusy: true, completion: completion)
    }

    private static func launch(
        root: URL,
        port: UInt16,
        retryOnBusy: Bool,
        completion: @escaping (Result<URL, Error>) -> Void
    ) -> LocalWebServer? {
        do {
            let parameters = NWParameters.tcp
            parameters.allowLocalEndpointReuse = true
            let endpoint = port == 0 ? NWEndpoint.Port.any : (NWEndpoint.Port(rawValue: port) ?? .any)
            let listener = try NWListener(using: parameters, on: endpoint)
            let server = LocalWebServer(listener: listener, root: root, completion: completion)

            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    guard let actual = listener.port?.rawValue,
                          let url = URL(string: "http://127.0.0.1:\(actual)/")
                    else {
                        server.finish(.failure(ServerError.noPort))
                        return
                    }
                    server.finish(.success(url))
                case .failed(let error):
                    if retryOnBusy, case .posix(let code) = error, code == .EADDRINUSE {
                        // Another process holds the fixed port; open the app anyway.
                        _ = launch(root: root, port: 0, retryOnBusy: false, completion: completion)
                        return
                    }
                    server.finish(.failure(error))
                default:
                    break
                }
            }

            listener.newConnectionHandler = { connection in
                server.serve(connection)
            }
            listener.start(queue: server.queue)
            return server
        } catch {
            completion(.failure(error))
            return nil
        }
    }

    private func finish(_ result: Result<URL, Error>) {
        let callback = completion
        completion = nil
        DispatchQueue.main.async {
            callback?(result)
        }
    }

    // MARK: - HTTP

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(on: connection, buffer: Data())
    }

    private func read(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] chunk, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            var data = buffer
            if let chunk { data.append(chunk) }
            if let end = data.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: data[..<end.lowerBound], as: UTF8.self)
                let length = Self.contentLength(head)
                let body = Data(data[end.upperBound...])
                if body.count >= length {
                    self.respond(to: head, body: Data(body.prefix(length)), on: connection)
                    return
                }
            }
            if isComplete || error != nil || data.count > 8 * 1024 * 1024 {
                connection.cancel()
                return
            }
            self.read(on: connection, buffer: data)
        }
    }

    private func respond(to head: String, body: Data, on connection: NWConnection) {
        let lines = head.components(separatedBy: "\r\n")
        let parts = (lines.first ?? "").split(separator: " ")
        guard parts.count >= 2 else {
            send(status: "400 Bad Request", body: Data(), type: "text/plain; charset=utf-8", on: connection, headOnly: true)
            return
        }
        let method = String(parts[0]).uppercased()
        let target = String(parts[1])
        let path = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? "/"

        if path.hasPrefix("/starling/") {
            guard Self.header(lines, "x-financehub-token") == clientToken else {
                sendJSON(["ok": false, "error": "The FinanceHub app rejected this request."], status: "403 Forbidden", on: connection)
                return
            }
            handleStarling(path: path, query: Self.queryItems(target), method: method, body: body, on: connection)
            return
        }

        if path.hasPrefix("/api/ai/") {
            guard Self.header(lines, "x-financehub-token") == clientToken else {
                sendJSON(["ok": false, "error": "The FinanceHub app rejected this request."], status: "403 Forbidden", on: connection)
                return
            }
            handleAi(
                path: path,
                query: Self.queryItems(target),
                method: method,
                body: body,
                authorization: Self.header(lines, "authorization"),
                on: connection
            )
            return
        }

        guard method == "GET" || method == "HEAD" else {
            send(status: "405 Method Not Allowed", body: Data(), type: "text/plain; charset=utf-8", on: connection, headOnly: true)
            return
        }
        let headOnly = method == "HEAD"
        guard let file = resolve(target), let contents = try? Data(contentsOf: file) else {
            send(status: "404 Not Found", body: Data("Not found".utf8), type: "text/plain; charset=utf-8", on: connection, headOnly: headOnly)
            return
        }
        send(status: "200 OK", body: contents, type: Self.mimeType(for: file.pathExtension), on: connection, headOnly: headOnly)
    }

    /// A path inside the bundle. Client-side routes fall back to `index.html`, the
    /// way Pages does, and `..` can never climb out of the bundle.
    private func resolve(_ requestPath: String) -> URL? {
        let path = requestPath.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"
        let decoded = path.removingPercentEncoding ?? path
        guard !decoded.contains("..") else { return nil }
        let relative = decoded.hasPrefix("/") ? String(decoded.dropFirst()) : decoded
        var file = root.appendingPathComponent(relative.isEmpty ? "index.html" : relative)
        var isDirectory: ObjCBool = false
        if FileManager.default.fileExists(atPath: file.path, isDirectory: &isDirectory), isDirectory.boolValue {
            file.appendPathComponent("index.html")
        }
        if !FileManager.default.fileExists(atPath: file.path) {
            file = root.appendingPathComponent("index.html")
        }
        return file
    }

    private func send(status: String, body: Data, type: String, on connection: NWConnection, headOnly: Bool) {
        var header = "HTTP/1.1 \(status)\r\n"
        header += "Content-Type: \(type)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        // The app must never render a previous bundled build from a cache.
        header += "Cache-Control: no-store, no-cache, must-revalidate\r\n"
        header += "Pragma: no-cache\r\n"
        header += "Connection: close\r\n\r\n"
        var payload = Data(header.utf8)
        if !headOnly { payload.append(body) }
        connection.send(content: payload, completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    // MARK: - Request helpers

    private static func contentLength(_ head: String) -> Int {
        guard let value = header(head.components(separatedBy: "\r\n"), "content-length"),
              let length = Int(value), length > 0
        else { return 0 }
        return length
    }

    private static func header(_ lines: [String], _ name: String) -> String? {
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            if line[..<colon].trimmingCharacters(in: .whitespaces).lowercased() == name {
                return String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            }
        }
        return nil
    }

    private static func queryItems(_ target: String) -> [String: String] {
        guard let mark = target.firstIndex(of: "?") else { return [:] }
        var items: [String: String] = [:]
        for pair in target[target.index(after: mark)...].split(separator: "&") {
            let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let key = String(parts[0]).removingPercentEncoding ?? String(parts[0])
            let value = parts.count > 1 ? (String(parts[1]).removingPercentEncoding ?? String(parts[1])) : ""
            items[key] = value
        }
        return items
    }

    private func sendJSON(_ payload: [String: Any], status: String = "200 OK", on connection: NWConnection) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else {
            connection.cancel()
            return
        }
        send(status: status, body: data, type: "application/json; charset=utf-8", on: connection, headOnly: false)
    }

    private func replyJSON(_ value: Any, on connection: NWConnection) {
        sendJSON(["ok": true, "value": value], on: connection)
    }

    private func replyError(_ message: String, on connection: NWConnection) {
        sendJSON(["ok": false, "error": message], on: connection)
    }

    // MARK: - FinanceHub agent (hosted on camelRun behind the Pages function)

    private static let aiOrigin = "https://financehub-uk.pages.dev"

    /// Forwards the page's same-origin /api/ai calls to the hosted FinanceHub function.
    /// The local server only answers the per-launch token, so another app on the phone
    /// cannot use this path. The camelRun tenant key stays on the server.
    private func handleAi(path: String, query: [String: String], method: String, body: Data, authorization: String?, on connection: NWConnection) {
        let routes: [(path: String, method: String)] = [
            ("/api/ai/status", "GET"),
            ("/api/ai/chat", "POST"),
            ("/api/ai/guess", "POST"),
            ("/api/ai/brief", "POST"),
            ("/api/ai/reset", "POST"),
        ]
        guard let route = routes.first(where: { $0.path == path }) else {
            sendJSON(["ok": false, "error": "Unknown AI request."], status: "404 Not Found", on: connection)
            return
        }
        guard method == route.method else {
            replyError("Use \(route.method) for that request.", on: connection)
            return
        }
        var urlString = Self.aiOrigin + path
        if path == "/api/ai/status", query["live"] == "1" { urlString += "?live=1" }
        guard let url = URL(string: urlString) else {
            replyError("The FinanceHub agent request could not be built.", on: connection)
            return
        }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let authorization, !authorization.isEmpty {
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
        }
        if method == "POST" {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        request.setValue("FinanceHub/\(version)", forHTTPHeaderField: "User-Agent")

        URLSession.shared.dataTask(with: request) { data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let payload = data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            if (200..<300).contains(status), let payload {
                self.replyJSON(payload, on: connection)
                return
            }
            let message = ((payload as? [String: Any])?["error"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                ?? "The FinanceHub agent answered HTTP \(status)."
            self.replyError(message, on: connection)
        }.resume()
    }

    // MARK: - Starling (the same calls the Windows bridge offers)

    private static let starlingAPI = "https://api.starlingbank.com/api/v2"

    private func handleStarling(path: String, query: [String: String], method: String, body: Data, on connection: NWConnection) {
        switch path {
        case "/starling/status":
            replyJSON(["hasToken": StarlingKeychain.hasToken, "secureStorage": true], on: connection)

        case "/starling/token":
            guard method == "POST" else { replyError("Use POST for that request.", on: connection); return }
            let record = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            let token = (record?["token"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard token.count >= 20, token.count <= 4096, token.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
                replyError("Paste a valid Starling personal access token", on: connection)
                return
            }
            guard StarlingKeychain.save(token) else {
                replyError("The Starling token could not be saved to the Keychain.", on: connection)
                return
            }
            replyJSON(["hasToken": true, "secureStorage": true], on: connection)

        case "/starling/forget":
            StarlingKeychain.delete()
            replyJSON(["hasToken": false, "secureStorage": true], on: connection)

        case "/starling/accounts":
            guard let token = StarlingKeychain.read() else {
                replyError("Save a Starling personal access token first", on: connection)
                return
            }
            starlingGET("/accounts", token: token) { result in
                switch result {
                case .failure(let error):
                    self.replyError(error.message, on: connection)
                case .success(let payload):
                    let accounts = ((payload as? [String: Any])?["accounts"] as? [[String: Any]] ?? []).compactMap { account -> [String: Any]? in
                        guard let uid = account["accountUid"] as? String,
                              let category = account["defaultCategory"] as? String ?? account["defaultCategoryUid"] as? String,
                              let name = account["name"] as? String
                        else { return nil }
                        return [
                            "accountUid": uid,
                            "defaultCategoryUid": category,
                            "name": name,
                            "accountType": account["accountType"] as? String ?? "",
                            "currency": account["currency"] as? String ?? "",
                            "createdAt": account["createdAt"] as? String ?? "",
                        ]
                    }
                    self.replyJSON(accounts, on: connection)
                }
            }

        case "/starling/balance":
            let accountUid = query["accountUid"] ?? ""
            guard UUID(uuidString: accountUid) != nil else {
                replyError("Choose a valid Starling account first", on: connection)
                return
            }
            guard let token = StarlingKeychain.read() else {
                replyError("Save a Starling personal access token first", on: connection)
                return
            }
            starlingGET("/accounts/\(accountUid)/balance", token: token) { result in
                switch result {
                case .failure(let error):
                    self.replyError(error.message, on: connection)
                case .success(let payload):
                    let body = payload as? [String: Any] ?? [:]
                    func pence(_ key: String) -> Any {
                        ((body[key] as? [String: Any])?["minorUnits"] as? Int).map { $0 as Any } ?? NSNull()
                    }
                    self.replyJSON([
                        "currency": (body["clearedBalance"] as? [String: Any])?["currency"] as? String
                            ?? (body["effectiveBalance"] as? [String: Any])?["currency"] as? String
                            ?? "",
                        "clearedPence": pence("clearedBalance"),
                        "effectivePence": pence("effectiveBalance"),
                        "pendingPence": pence("pendingTransactions"),
                        "availablePence": pence("availableToSpend"),
                    ], on: connection)
                }
            }

        case "/starling/transactions":
            let accountUid = query["accountUid"] ?? ""
            let categoryUid = query["categoryUid"] ?? ""
            guard UUID(uuidString: accountUid) != nil, UUID(uuidString: categoryUid) != nil else {
                replyError("Choose a valid Starling account first", on: connection)
                return
            }
            guard let min = Self.starlingDate(query["min"]), let max = Self.starlingDate(query["max"]) else {
                replyError("Choose a valid start and end date.", on: connection)
                return
            }
            if max < min { replyError("The end date must not be before the start date.", on: connection); return }
            let formatter = Self.starlingFormatter()
            let days = formatter.date(from: max).flatMap { end in
                formatter.date(from: min).map { start in Calendar(identifier: .gregorian).dateComponents([.day], from: start, to: end).day ?? 0 }
            } ?? 0
            guard days <= 365 else {
                replyError("Starling allows at most one year of transactions per request.", on: connection)
                return
            }
            guard let token = StarlingKeychain.read() else {
                replyError("Save a Starling personal access token first", on: connection)
                return
            }
            let minStamp = "\(min)T00:00:00.000Z"
            let maxStamp = "\(max)T23:59:59.999Z"
            var components = URLComponents()
            components.queryItems = [
                URLQueryItem(name: "minTransactionTimestamp", value: minStamp),
                URLQueryItem(name: "maxTransactionTimestamp", value: maxStamp),
            ]
            let path = "/feed/account/\(accountUid)/category/\(categoryUid)/transactions-between?\(components.percentEncodedQuery ?? "")"
            starlingGET(path, token: token) { result in
                switch result {
                case .failure(let error):
                    self.replyError(error.message, on: connection)
                case .success(let payload):
                    let items = ((payload as? [String: Any])?["feedItems"] as? [[String: Any]] ?? []).map { item -> [String: Any] in
                        let amount = item["amount"] as? [String: Any]
                        return [
                            "feedItemUid": item["feedItemUid"] as? String ?? "",
                            "status": item["status"] as? String ?? "",
                            "direction": item["direction"] as? String ?? "",
                            "amount": [
                                "currency": amount?["currency"] as? String ?? "",
                                "minorUnits": amount?["minorUnits"] as? Int ?? amount?["minorUnit"] as? Int ?? 0,
                            ],
                            "transactionTime": item["transactionTime"] as? String ?? "",
                            "counterPartyName": item["counterPartyName"] as? String ?? "",
                            "reference": item["reference"] as? String ?? "",
                            "transactionType": item["transactionType"] as? String ?? "",
                        ]
                    }
                    self.replyJSON(items, on: connection)
                }
            }

        default:
            sendJSON(["ok": false, "error": "Unknown banking request."], status: "404 Not Found", on: connection)
        }
    }

    private static func starlingDate(_ value: String?) -> String? {
        guard let value, value.range(of: "^\\d{4}-\\d{2}-\\d{2}$", options: .regularExpression) != nil else { return nil }
        return starlingFormatter().date(from: value) == nil ? nil : value
    }

    private static func starlingFormatter() -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }

    private struct StarlingFailure: Error {
        let message: String
    }

    /// The Starling call itself. URLSession talks to Starling directly: the page
    /// never sees the token, and there is no CORS to work around.
    private func starlingGET(_ path: String, token: String, completion: @escaping (Result<Any, StarlingFailure>) -> Void) {
        guard let url = URL(string: Self.starlingAPI + path) else {
            completion(.failure(StarlingFailure(message: "The Starling request could not be built.")))
            return
        }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        request.setValue("FinanceHub/\(version)", forHTTPHeaderField: "User-Agent")

        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error {
                completion(.failure(StarlingFailure(message: error.localizedDescription)))
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let payload = data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            guard (200..<300).contains(status) else {
                completion(.failure(StarlingFailure(message: Self.starlingMessage(status: status, payload: payload))))
                return
            }
            completion(.success(payload ?? [:]))
        }.resume()
    }

    private static func starlingMessage(status: Int, payload: Any?) -> String {
        switch status {
        case 401: return "Starling rejected the personal access token. Create a new token and try again."
        case 403: return "Starling did not grant this token the account:read and transaction:read scopes."
        case 429: return "Starling is rate-limiting this app. Wait a moment and try again."
        case 400: return "Starling rejected the date range or account. Check the account and the open period."
        default:
            let detail = ((payload as? [String: Any])?["error_description"] as? String).map { " \($0.prefix(160))" } ?? ""
            return "Starling returned HTTP \(status).\(detail)"
        }
    }

    private static func mimeType(for pathExtension: String) -> String {
        switch pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "txt": return "text/plain; charset=utf-8"
        case "map": return "application/json; charset=utf-8"
        default: return "application/octet-stream"
        }
    }
}
