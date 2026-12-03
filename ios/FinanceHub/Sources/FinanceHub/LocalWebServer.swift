import Foundation
import Network

/// Serves the web build bundled inside the app, from the phone itself.
///
/// A loopback HTTP origin is deliberate. `file://` and custom URL schemes are not
/// secure contexts in WKWebView, and the app needs one for WebCrypto (the vault
/// and the sealed AI key), IndexedDB and service workers. `127.0.0.1` is treated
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
                self.respond(to: head, on: connection)
                return
            }
            if isComplete || error != nil || data.count > 64 * 1024 {
                connection.cancel()
                return
            }
            self.read(on: connection, buffer: data)
        }
    }

    private func respond(to head: String, on connection: NWConnection) {
        let requestLine = head.split(separator: "\r\n").first.map(String.init) ?? ""
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2, parts[0] == "GET" || parts[0] == "HEAD" else {
            send(status: "405 Method Not Allowed", body: Data(), type: "text/plain; charset=utf-8", on: connection, headOnly: true)
            return
        }
        let headOnly = parts[0] == "HEAD"
        guard let file = resolve(String(parts[1])), let body = try? Data(contentsOf: file) else {
            send(status: "404 Not Found", body: Data("Not found".utf8), type: "text/plain; charset=utf-8", on: connection, headOnly: headOnly)
            return
        }
        send(status: "200 OK", body: body, type: Self.mimeType(for: file.pathExtension), on: connection, headOnly: headOnly)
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
