import Foundation
import LocalAuthentication
import Security

/// The credential-vault passphrase, kept in the iPhone Keychain behind
/// `.userPresence`: reading it needs Face ID, Touch ID or the device passcode,
/// and it is never readable after the first unlock following a reboot on another
/// device because the item is `ThisDeviceOnly`.
///
/// The passphrase still has to reach JavaScript, because the vault is decrypted
/// with WebCrypto in the web app. It is handed over only after the same
/// authentication that unlocked the shell, and it is never written to the web
/// app's own storage.
enum VaultKeychain {
    private static let service = "uk.financehub.app.vault"
    private static let account = "vault-passphrase"
    private static let savedFlagKey = "financehub.lock.passphraseSaved"

    private static func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    /// A non-prompting answer, so the lock screen can say whether Face ID will
    /// also bring the vault back without asking to read the Keychain yet.
    static var hasPassphrase: Bool {
        UserDefaults.standard.bool(forKey: savedFlagKey)
    }

    static func save(_ passphrase: String) -> Bool {
        guard let data = passphrase.data(using: .utf8) else { return false }
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            .userPresence,
            nil
        ) else { return false }

        SecItemDelete(baseQuery() as CFDictionary)

        var item = baseQuery()
        item[kSecValueData as String] = data
        item[kSecAttrAccessControl as String] = access
        item[kSecAttrLabel as String] = "FinanceHub vault passphrase"

        let status = SecItemAdd(item as CFDictionary, nil)
        let saved = status == errSecSuccess
        UserDefaults.standard.set(saved, forKey: savedFlagKey)
        return saved
    }

    /// `context` is the already-authenticated context from `DeviceAuth`, which
    /// is what keeps this from asking for Face ID a second time.
    static func read(context: LAContext) -> String? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecUseAuthenticationContext as String] = context

        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let passphrase = String(data: data, encoding: .utf8)
        else {
            return nil
        }
        return passphrase
    }

    @discardableResult
    static func delete() -> Bool {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        UserDefaults.standard.set(false, forKey: savedFlagKey)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
