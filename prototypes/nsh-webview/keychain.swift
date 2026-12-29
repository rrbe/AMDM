import Foundation
import Security

// A private app key, never passed as an argument or written to the profile.
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.amdm.nsh-preview",
    kSecAttrAccount as String: "connections"
]
var result: CFTypeRef?
let status = SecItemCopyMatching(query.merging([kSecReturnData as String: true]) { _, b in b } as CFDictionary, &result)
if status == errSecSuccess, let key = result as? Data {
    FileHandle.standardOutput.write(key)
} else if status == errSecItemNotFound && CommandLine.arguments.last == "create" {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, 32, &bytes) == errSecSuccess else { exit(1) }
    let key = Data(bytes)
    let item = query.merging([kSecValueData as String: key]) { _, b in b }
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { exit(1) }
    FileHandle.standardOutput.write(key)
} else {
    FileHandle.standardError.write(Data("Keychain error \(status)\n".utf8))
    exit(1)
}
