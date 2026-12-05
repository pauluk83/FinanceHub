import AuthenticationServices
import Foundation
import Network
import UIKit

/// Google sign-in for the bundled app.
///
/// Google refuses to show its consent screen inside an embedded web view, so the
/// flow runs in the system authentication sheet (`ASWebAuthenticationSession`).
/// Supabase only honours a `redirectTo` that is on the project's redirect
/// allow-list, and that list already holds the desktop callback
/// `http://127.0.0.1:53682/auth/callback`; this class serves that one request on
/// the phone and answers it with a redirect to `financehub://auth/callback`, the
/// scheme the app already declares. The web app keeps the PKCE verifier and
/// exchanges the code it gets back, so no token ever passes through the shell.
@MainActor
final class OAuthSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let callbackScheme = "financehub"
    static let callbackHost = "auth"
    static let callbackPort: UInt16 = 53682
    static let callbackPath = "/auth/callback"
    /// Must match an entry on the Supabase redirect allow-list, or Supabase
    /// silently sends the browser to the Site URL instead.
    static let redirectURL = "http://127.0.0.1:\(callbackPort)\(callbackPath)"

    private var session: ASWebAuthenticationSession?
    private var listener: NWListener?
    private var completion: ((Result<URL, Error>) -> Void)?

    enum SignInError: LocalizedError {
        case invalidURL
        case callbackUnavailable
        case noCode

        var errorDescription: String? {
            switch self {
            case .invalidURL: return "The sign-in link was not valid."
            case .callbackUnavailable: return "Google sign-in could not open its callback on this iPhone."
            case .noCode: return "Google sign-in did not finish. Try again."
            }
        }
    }

    /// Opens the provider page in the authentication sheet and resumes once the
    /// page's own callback URL comes back.
    func start(authorizeURL: String, completion: @escaping (Result<URL, Error>) -> Void) {
        guard let url = URL(string: authorizeURL), url.scheme?.lowercased() == "https" else {
            completion(.failure(SignInError.invalidURL))
            return
        }
        cancel()
        self.completion = completion
        guard startCallbackServer() else {
            self.completion = nil
            completion(.failure(SignInError.callbackUnavailable))
            return
        }

        let session = ASWebAuthenticationSession(
            url: url,
            callbackURLScheme: Self.callbackScheme
        ) { [weak self] callback, error in
            Task { @MainActor in
                guard let self else { return }
                if let callback {
                    self.finish(.success(callback))
                    return
                }
                if let error {
                    self.finish(.failure(error))
                } else {
                    self.finish(.failure(SignInError.noCode))
                }
            }
        }
        session.presentationContextProvider = self
        // A shared browser session keeps an existing Google session, the same way
        // signing in on the hosted site does.
        session.prefersEphemeralWebBrowserSession = false
        self.session = session
        if !session.start() {
            finish(.failure(SignInError.invalidURL))
        }
    }

    /// The sheet is dismissed by the system when the callback scheme is seen; a
    /// second attempt or a dismiss by the user leaves nothing behind.
    func cancel() {
        if completion != nil {
            completion = nil
        }
        session?.cancel()
        session = nil
        stopCallbackServer()
    }

    // MARK: - Loopback callback

    private func startCallbackServer() -> Bool {
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        guard let port = NWEndpoint.Port(rawValue: Self.callbackPort),
              let listener = try? NWListener(using: parameters, on: port)
        else { return false }

        let queue = DispatchQueue(label: "uk.financehub.app.oauth-callback")
        listener.stateUpdateHandler = { [weak self] state in
            guard case .failed = state else { return }
            Task { @MainActor in self?.finish(.failure(SignInError.callbackUnavailable)) }
        }
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: queue)
            self?.read(connection, buffer: Data(), queue: queue)
        }
        listener.start(queue: queue)
        self.listener = listener
        return true
    }

    private func stopCallbackServer() {
        listener?.cancel()
        listener = nil
    }

    private nonisolated func read(_ connection: NWConnection, buffer: Data, queue: DispatchQueue) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] chunk, _, isComplete, error in
            var data = buffer
            if let chunk { data.append(chunk) }
            if let end = data.range(of: Data("\r\n\r\n".utf8)) {
                let head = String(decoding: data[..<end.lowerBound], as: UTF8.self)
                self?.respond(head: head, on: connection)
                return
            }
            if isComplete || error != nil || data.count > 64 * 1024 {
                connection.cancel()
                return
            }
            self?.read(connection, buffer: data, queue: queue)
        }
    }

    /// One request, one answer: the query Supabase added (the authorization code
    /// or an error) is passed straight on to the app's own scheme.
    private nonisolated func respond(head: String, on connection: NWConnection) {
        let requestLine = head.components(separatedBy: "\r\n").first ?? ""
        let parts = requestLine.split(separator: " ")
        let target = parts.count >= 2 ? String(parts[1]) : ""
        guard target.hasPrefix(Self.callbackPath) else {
            write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", on: connection)
            return
        }
        let query = String(target.dropFirst(Self.callbackPath.count))
        guard !query.contains("\r"), !query.contains("\n") else {
            write("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", on: connection)
            return
        }
        let location = "\(Self.callbackScheme)://\(Self.callbackHost)/callback\(query)"
        write(
            "HTTP/1.1 302 Found\r\nLocation: \(location)\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            on: connection
        )
    }

    private nonisolated func write(_ text: String, on connection: NWConnection) {
        connection.send(content: Data(text.utf8), completion: .contentProcessed { _ in
            connection.cancel()
        })
    }

    // MARK: - Completion

    private func finish(_ result: Result<URL, Error>) {
        let callback = completion
        completion = nil
        stopCallbackServer()
        session = nil
        callback?(result)
    }

    /// The sheet needs a window to attach to.
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow
            ?? scenes.first?.windows.first(where: { $0.isKeyWindow })
            ?? scenes.first?.windows.first
        return window ?? ASPresentationAnchor()
    }
}
