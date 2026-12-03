import SwiftUI

@main
struct FinanceHubApp: App {
    @UIApplicationDelegateAdaptor(FinanceHubAppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}
