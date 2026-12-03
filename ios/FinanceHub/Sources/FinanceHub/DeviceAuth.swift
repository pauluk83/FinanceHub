import Foundation
import LocalAuthentication

/// Face ID, Touch ID or the device passcode — whichever the phone offers.
/// `.deviceOwnerAuthentication` is deliberate: a phone without Face ID must
/// still be lockable, and a failed Face ID scan falls back to the passcode.
enum DeviceAuth {
    /// "face", "touch", "passcode" (no biometry but a passcode) or "none".
    static func biometryKind() -> String {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            return "none"
        }
        switch context.biometryType {
        case .faceID: return "face"
        case .touchID: return "touch"
        default: return "passcode"
        }
    }

    static func isAvailable() -> Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    }

    /// The returned `LAContext` has already authenticated, so a Keychain read
    /// that reuses it does not prompt a second time.
    static func authenticate(reason: String, completion: @escaping (Result<LAContext, Error>) -> Void) {
        let context = LAContext()
        context.localizedCancelTitle = "Not now"
        context.localizedFallbackTitle = "Use Passcode"
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            completion(.failure(error ?? NSError(
                domain: "uk.financehub.app",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "This iPhone has no passcode, so it cannot lock the app."]
            )))
            return
        }
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, failure in
            if success {
                completion(.success(context))
                return
            }
            let nsError = failure as NSError?
            let cancelled = nsError?.code == LAError.userCancel.rawValue
                || nsError?.code == LAError.appCancel.rawValue
                || nsError?.code == LAError.systemCancel.rawValue
            if cancelled {
                completion(.failure(NSError(
                    domain: "uk.financehub.app",
                    code: LAError.userCancel.rawValue,
                    userInfo: [NSLocalizedDescriptionKey: "Cancelled"]
                )))
                return
            }
            completion(.failure(failure ?? NSError(
                domain: "uk.financehub.app",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Face ID did not recognise you."]
            )))
        }
    }
}
