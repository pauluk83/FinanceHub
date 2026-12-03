import Foundation

enum AppConfig {
    /// Where the bundled build came from. The app normally serves its own copy
    /// over 127.0.0.1 (see LocalWebServer); this is only the fallback when the
    /// bundle is missing from the app.
    static let hostedURL = URL(string: "https://financehub-uk.pages.dev/")!

    /// The fixed loopback port the in-app server prefers, so the origin stays
    /// stable across launches (local storage and Supabase redirects depend on it).
    static let localPort: UInt16 = LocalWebServer.preferredPort

    /// Hosts the web view may navigate inside the app. Everything else (changelog
    /// links, GitHub release, support) opens in Safari. The loopback origin is
    /// always internal.
    static let internalHosts = ["financehub-uk.pages.dev", "127.0.0.1"]

    static func isInternal(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        return internalHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }
}
