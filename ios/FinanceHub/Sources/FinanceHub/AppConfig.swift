import Foundation

enum AppConfig {
    /// The hosted FinanceHub bundle — the same build the login page serves.
    static let webAppURL = URL(string: "https://financehub-uk.pages.dev/")!

    /// Hosts the app is allowed to navigate inside the web view. Everything else
    /// (changelog links, GitHub release, support) opens in Safari.
    static let internalHosts = ["financehub-uk.pages.dev"]

    static func isInternal(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        return internalHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }
}
