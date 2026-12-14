// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import CryptoKit
import Foundation

/// What a sealed push says, as maxd writes it.
struct PushMessage: Codable, Equatable {
    struct Choice: Codable, Equatable {
        let id: String
        let label: String
    }

    /// What an action's push says of it, so the app can check a value
    /// typed in the notification before it goes: whether the agent waits
    /// for it, its fallback, and the value it asks for. A secret's push
    /// names only its kind, since a secret is never typed in a notification.
    struct Action: Codable, Equatable {
        struct Value: Codable, Equatable {
            let label: String
            let kind: String
            let placeholder: String?
        }

        let need: String
        let fallback: String?
        let value: Value?
    }

    let title: String
    let subtitle: String?
    let body: String
    let agent: String
    let device: String
    let attention: String?
    let options: [Choice]?
    /// Set on an action's push, and carried to the app under "m".
    var action: Action?

    /// The category of a request to reach another agent, which shows Allow
    /// once beside Deny, as the app names it.
    static let reachCategory = "agent-reach"

    /// Whether it's a request to reach another agent: maxd sends one as a
    /// permission push whose choices are Allow once and Deny and nothing else.
    var isReach: Bool {
        guard let options, options.count == 2 else { return false }
        return Set(options.map(\.id)) == ["allow_once", "deny"]
    }

    /// The category of a request for access an agent doesn't have, which
    /// shows Allow once, For 1 hour and Deny, as the app names it.
    static let accessCategory = "agent-access"

    /// Whether it's a request for access: maxd sends one as a permission
    /// push whose choices are Allow once, a time limit of an hour and Deny
    /// and nothing else. Always never comes from a notification.
    var isAccess: Bool {
        guard let options, options.count == 3 else { return false }
        return Set(options.map(\.id)) == ["allow_once", "allow_for:60", "deny"]
    }

    /// The category to show it in: a permission push that's a request to
    /// reach another agent gets Allow once beside Deny, one that asks for
    /// access gets For 1 hour too, and the rest keep the one maxd sent, as
    /// an action's do, which maxd picks by what the action asks.
    func category(for sent: String) -> String {
        guard sent == "permission" else { return sent }
        if isReach { return Self.reachCategory }
        return isAccess ? Self.accessCategory : sent
    }
}

enum PushOpenError: Error {
    case malformed
}

/// Opens what maxd seals: X25519 with a fresh key, HKDF-SHA256 salted with
/// both public keys, then ChaCha20-Poly1305. The sealed text is base64 of
/// the fresh public key, the nonce, the ciphertext and the tag.
enum PushOpen {
    static let info = Data("maxhq push 1".utf8)

    static func open(_ sealed: String, key: Data) throws -> Data {
        guard let bytes = Data(base64Encoded: sealed), bytes.count > 32 + 12 + 16 else {
            throw PushOpenError.malformed
        }
        let phone = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: key)
        let freshPublic = Data(bytes.prefix(32))
        let fresh = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: freshPublic)
        let shared = try phone.sharedSecretFromKeyAgreement(with: fresh)
        let symmetric = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: freshPublic + phone.publicKey.rawRepresentation,
            sharedInfo: info,
            outputByteCount: 32
        )
        let box = try ChaChaPoly.SealedBox(combined: Data(bytes.dropFirst(32)))
        return try ChaChaPoly.open(box, using: symmetric)
    }

    static func message(_ sealed: String, key: Data) throws -> PushMessage {
        try JSONDecoder().decode(PushMessage.self, from: open(sealed, key: key))
    }
}
