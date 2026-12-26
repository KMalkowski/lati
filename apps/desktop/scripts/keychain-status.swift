// Only inspect the default keychain's lock state. Never read a credential or prompt.
import Security
var keychain: SecKeychain?
var status: SecKeychainStatus = 0
if SecKeychainCopyDefault(&keychain) == errSecSuccess,
   SecKeychainGetStatus(keychain, &status) == errSecSuccess {
    print(status & SecKeychainStatus(kSecUnlockStateStatus) == 0 ? "locked" : "unlocked")
}
