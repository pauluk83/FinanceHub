import UIKit

/// The folder the build that kept receipt photos wrote to. Removing it at launch
/// is what makes "the photos are not kept" true on a phone that already has some:
/// one launch and the pictures are gone.
enum ReceiptCleanup {
    /// Only the JPEGs this app used to write, and only the folder it made, so a
    /// Documents path is never emptied wholesale.
    static func removeStoredScans() {
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let folder = documents.appendingPathComponent("Receipts", isDirectory: true)
        let manager = FileManager.default
        guard let entries = try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return }
        for file in entries where file.pathExtension.lowercased() == "jpg" {
            try? manager.removeItem(at: file)
        }
        if (try? manager.contentsOfDirectory(atPath: folder.path))?.isEmpty == true {
            try? manager.removeItem(at: folder)
        }
    }
}

/// SwiftUI has no hook for the Home Screen quick actions, so the app delegate
/// forwards the chosen shortcut and the web app opens the matching view.
@MainActor
final class FinanceHubAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Receipt scans are read for their figures and discarded now. A phone that
        // still has the photos from the build that kept them loses them here.
        ReceiptCleanup.removeStoredScans()
        return true
    }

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
