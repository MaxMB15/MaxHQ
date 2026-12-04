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

    let title: String
    let subtitle: String?
    let body: String
    let agent: String
    let device: String
    let attention: String?
    let options: [Choice]?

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
    /// access gets For 1 hour too, and the rest keep the one maxd sent.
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
