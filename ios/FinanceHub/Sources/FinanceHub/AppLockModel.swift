import Foundation
import SwiftUI

/// The iPhone app lock. Unlike the web PIN (which is offered only for the
/// device-only workspace), this covers the whole shell — the hosted bundle
/// included — so it also covers the AI section.
///
/// The vault passphrase is read from the Keychain once, on the same
/// authentication that opens the app, and kept in memory only while unlocked.
@MainActor
final class AppLockModel: ObservableObject {
    @Published private(set) var locked: Bool
    @Published private(set) var enabled: Bool
    @Published private(set) var busy = false
    @Published private(set) var biometry: String
    @Published private(set) var hasSavedPassphrase: Bool
    @Published var error: String?

    /// Non-nil only between a successful unlock and the next lock.
    private(set) var unlockPassphrase: String?
    /// Called with `true` when the shell locks and `false` when it opens.
    var onLockChanged: ((Bool) -> Void)?

    private var idleMinutes: Int
    private var idleTimer: Timer?
    private static let enabledKey = "financehub.lock.enabled"
    private static let idleKey = "financehub.lock.idleMinutes"
    private static let defaultIdle = 5

    init() {
        let defaults = UserDefaults.standard
        let available = DeviceAuth.isAvailable()
        biometry = DeviceAuth.biometryKind()
        idleMinutes = defaults.object(forKey: Self.idleKey) as? Int ?? Self.defaultIdle
        hasSavedPassphrase = VaultKeychain.hasPassphrase

        let stored = defaults.object(forKey: Self.enabledKey) as? Bool
        // On by default when the phone can authenticate; a device with no
        // passcode stays unlocked rather than trapping the owner outside.
        let resolved = stored ?? available
        let active = resolved && available
        enabled = active
        locked = active
        if stored == nil { defaults.set(active, forKey: Self.enabledKey) }
    }

    // MARK: - Locking

    func lockNow() {
        guard enabled, !locked else { return }
        applyLocked(true)
    }

    private func applyLocked(_ next: Bool) {
        locked = next
        if next {
            // A locked app keeps no derived vault key, and no passphrase.
            unlockPassphrase = nil
            idleTimer?.invalidate()
            idleTimer = nil
        } else {
            startIdleTimer()
        }
        onLockChanged?(next)
    }

    /// Locking on background is immediate: the app switcher snapshot must never
    /// show balances, and there is no grace period for a stolen unlocked phone.
    func didEnterBackground() {
        if enabled { applyLocked(true) }
    }

    func didBecomeActive() {
        if !locked { startIdleTimer() }
    }

    func noteActivity() {
        guard !locked, enabled else { return }
        startIdleTimer()
    }

    private func startIdleTimer() {
        idleTimer?.invalidate()
        guard enabled, idleMinutes > 0 else { return }
        idleTimer = Timer.scheduledTimer(withTimeInterval: Double(idleMinutes) * 60, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.lockNow() }
        }
    }

    // MARK: - Settings

    func setEnabled(_ next: Bool) -> Bool {
        guard !next || DeviceAuth.isAvailable() else {
            error = "This iPhone has no passcode set, so the app lock cannot be turned on."
            return false
        }
        enabled = next
        UserDefaults.standard.set(next, forKey: Self.enabledKey)
        if !next {
            idleTimer?.invalidate()
            idleTimer = nil
            applyLocked(false)
        } else if !locked {
            startIdleTimer()
        }
        return true
    }

    func setIdleMinutes(_ minutes: Int) -> Int {
        let clamped = max(1, min(60, minutes))
        idleMinutes = clamped
        UserDefaults.standard.set(clamped, forKey: Self.idleKey)
        if !locked { startIdleTimer() }
        return clamped
    }

    func forgetPassphrase() {
        VaultKeychain.delete()
        unlockPassphrase = nil
        hasSavedPassphrase = false
    }

    func savePassphrase(_ passphrase: String) -> Bool {
        // An empty passphrase means "stop remembering it", never a stored blank.
        guard !passphrase.isEmpty else {
            forgetPassphrase()
            return true
        }
        let saved = VaultKeychain.save(passphrase)
        hasSavedPassphrase = saved
        if saved, !locked { unlockPassphrase = passphrase }
        return saved
    }

    // MARK: - Unlocking

    func unlock() {
        guard enabled, locked, !busy else { return }
        busy = true
        error = nil
        DeviceAuth.authenticate(reason: "Unlock FinanceHub") { [weak self] result in
            Task { @MainActor in
                guard let self else { return }
                self.busy = false
                switch result {
                case .success(let context):
                    self.unlockPassphrase = VaultKeychain.read(context: context)
                    self.hasSavedPassphrase = self.unlockPassphrase != nil
                    self.error = nil
                    self.applyLocked(false)
                case .failure(let failure):
                    let nsError = failure as NSError
                    self.error = nsError.code == 1 || nsError.localizedDescription == "Cancelled"
                        ? nil
                        : "Face ID did not recognise you. Try again, or use the iPhone passcode."
                }
            }
        }
    }
}
