// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import Foundation
import Security
import UserNotifications

/// Opens each push with the phone's push key and shows what it says. On
/// any failure the push shows as it came, "An agent needs you". It never
/// reaches the network.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard
            let content = request.content.mutableCopy() as? UNMutableNotificationContent,
            let sealed = content.userInfo["c"] as? String,
            let message = try? PushOpen.message(sealed, keys: Self.pushKeys())
        else {
            contentHandler(request.content)
            return
        }
        content.title = message.title
        content.subtitle = message.subtitle ?? ""
        content.body = message.body
        content.categoryIdentifier = message.category(for: content.categoryIdentifier)
        // The app reads the agent, the request and its choices from "m".
        if let opened = try? JSONEncoder().encode(message),
           let json = try? JSONSerialization.jsonObject(with: opened)
        {
            content.userInfo["m"] = json
        }
        contentHandler(content)
    }

    /// The push keys the app keeps in the Keychain group the two share.
    private static func pushKeys() -> PushKeys {
        PushKeys(x25519: pushKey("x25519"), xwing: pushKey("xwing"))
    }

    private static func pushKey(_ account: String) -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "maxhq.phone-key",
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let key = item as? Data, key.count == 32
        else {
            return nil
        }
        return key
    }
}
