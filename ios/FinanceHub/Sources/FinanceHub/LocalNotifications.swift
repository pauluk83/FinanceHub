import Foundation
import UserNotifications

/// One alert the page asked for. Anything unreadable or already past is dropped
/// rather than shown at an invented time.
struct LocalAlert {
    let id: String
    let title: String
    let body: String
    let at: Date
    /// The page section a tap should open, when the alert names one.
    let view: String?

    init?(json: [String: Any]) {
        guard let rawId = (json["id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawId.isEmpty,
              let rawTitle = (json["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawTitle.isEmpty,
              let atText = json["at"] as? String,
              let at = LocalAlert.instant(atText),
              at > Date()
        else { return nil }
        id = rawId.hasPrefix(LocalNotifications.prefix) ? rawId : LocalNotifications.prefix + rawId
        title = String(rawTitle.prefix(160))
        body = String(((json["body"] as? String) ?? "").prefix(400))
        let rawView = (json["view"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        view = rawView.isEmpty ? nil : String(rawView.prefix(40))
        self.at = at
    }

    /// `Date.toISOString()` always carries milliseconds, which the plain ISO-8601
    /// formatter refuses; accept both shapes.
    private static func instant(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

/// Local alerts for the iPhone shell.
///
/// WKWebView has no Web Push, and this sideloaded build has no APNs server or push
/// entitlement, so the shell schedules the app's own derived alerts with
/// `UNUserNotificationCenter` instead. iOS holds the schedule, so an alert still
/// appears on the lock screen while FinanceHub is closed; nothing is sent from a
/// server and no device token leaves the phone.
@MainActor
final class LocalNotifications: NSObject {
    static let shared = LocalNotifications()

    /// iOS keeps at most 64 pending notifications for an app. Stopping short of
    /// that leaves room for the system and for a second set during a replace.
    nonisolated static let limit = 60
    /// Every request this app owns starts here, so a sync can replace exactly its
    /// own alerts and never touch anything else.
    nonisolated static let prefix = "financehub."

    struct Result {
        let granted: Bool
        let scheduled: Int
    }

    private let centre = UNUserNotificationCenter.current()

    private override init() {
        super.init()
        // Without a delegate a local alert that fires while the app is open is
        // swallowed; with one it shows, and a tap is routed to its section.
        centre.delegate = self
    }

    /// Whether alerts may be shown, without asking for permission.
    func status() async -> Result {
        let granted = (await centre.notificationSettings()).authorizationStatus.allowsAlerts
        let scheduled = await pendingCount()
        return Result(granted: granted, scheduled: scheduled)
    }

    /// Replace this app's pending alerts with `alerts`, asking for permission the
    /// first time only. Returns what iOS now holds, so the page can say how many.
    func replace(with alerts: [LocalAlert]) async -> Result {
        guard !alerts.filter({ $0.at > Date() }).isEmpty else {
            await clearPending()
            let granted = (await centre.notificationSettings()).authorizationStatus.allowsAlerts
            return Result(granted: granted, scheduled: 0)
        }
        guard await requestIfNeeded() else {
            await clearPending()
            return Result(granted: false, scheduled: 0)
        }
        await clearPending()
        let upcoming = alerts
            .filter { $0.at > Date() }
            .sorted { $0.at < $1.at }
            .prefix(Self.limit)
        for alert in upcoming {
            let content = UNMutableNotificationContent()
            content.title = alert.title
            content.body = alert.body
            content.sound = .default
            content.threadIdentifier = "financehub.alerts"
            if let view = alert.view { content.userInfo = ["view": view] }
            var when = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: alert.at)
            when.second = 0
            let request = UNNotificationRequest(
                identifier: alert.id,
                content: content,
                trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
            )
            try? await centre.add(request)
        }
        let scheduled = await pendingCount()
        return Result(granted: true, scheduled: scheduled)
    }

    /// The page derives seven days of alerts, so a stale schedule must not outlive
    /// one that has changed. Only this app's identifiers are touched.
    private func clearPending() async {
        let ours = await centre.pendingNotificationRequests()
            .map(\.identifier)
            .filter { $0.hasPrefix(Self.prefix) }
        if !ours.isEmpty {
            centre.removePendingNotificationRequests(withIdentifiers: ours)
        }
    }

    private func pendingCount() async -> Int {
        await centre.pendingNotificationRequests().filter { $0.identifier.hasPrefix(Self.prefix) }.count
    }

    private func requestIfNeeded() async -> Bool {
        let status = (await centre.notificationSettings()).authorizationStatus
        if status.allowsAlerts { return true }
        if status == .denied { return false }
        return (try? await centre.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }
}

private extension UNAuthorizationStatus {
    var allowsAlerts: Bool {
        switch self {
        case .authorized, .provisional, .ephemeral: return true
        default: return false
        }
    }
}

extension LocalNotifications: UNUserNotificationCenterDelegate {
    /// Show the alert even when FinanceHub is in front; the bell list is still the
    /// place that keeps it, so nothing is lost if the banner is ignored.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    /// A tap opens the section the alert came from, through the same navigation
    /// event a Home Screen shortcut uses.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        if let view = response.notification.request.content.userInfo["view"] as? String, !view.isEmpty {
            MainActor.assumeIsolated { ShellBridge.requestNavigation(view) }
        }
        completionHandler()
    }
}
