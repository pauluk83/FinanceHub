import UIKit

/// SwiftUI has no hook for the Home Screen quick actions, so the app delegate
/// forwards the chosen shortcut and the web app opens the matching view.
@MainActor
final class FinanceHubAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let view: String
        switch shortcutItem.type {
        case "add": view = "transactions"
        case "import": view = "import"
        default: view = "reports"
        }
        ShellBridge.requestNavigation(view)
        completionHandler(true)
    }
}
