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
    /// It's sealed to a key this phone doesn't have, or can't use.
    case noKey
}

/// The private keys a push may be sealed to, each 32 bytes.
struct PushKeys {
    /// The key the phone paired with.
    let x25519: Data?
    /// The X-Wing seed, which the app makes on iOS 26 and later.
    let xwing: Data?
}

/// Opens what maxd seals. Text that starts with `hybrid` is sealed to the
/// phone's X-Wing key, which holds against a quantum computer; the rest is
/// sealed to its X25519 key, by a maxd or for a phone without the other.
enum PushOpen {
    static let info = Data("maxhq push 1".utf8)
    static let hybrid = "2."
    static let hybridInfo = Data("maxhq push 2".utf8)
    /// The length of X-Wing's encapsulated key, which starts the bytes.
    static let encapsulated = 1120

    static func open(_ sealed: String, keys: PushKeys) throws -> Data {
        if sealed.hasPrefix(hybrid) {
            guard #available(iOS 26, macOS 26, *), let key = keys.xwing else {
                throw PushOpenError.noKey
            }
            return try openHybrid(String(sealed.dropFirst(hybrid.count)), key: key)
        }
        guard let key = keys.x25519 else { throw PushOpenError.noKey }
        return try open(sealed, key: key)
    }

    /// HPKE (RFC 9180) with X-Wing, HKDF-SHA256 and ChaCha20-Poly1305: base64
    /// of the encapsulated key, the ciphertext and the tag.
    @available(iOS 26, macOS 26, *)
    private static func openHybrid(_ sealed: String, key: Data) throws -> Data {
        guard let bytes = Data(base64Encoded: sealed), bytes.count > encapsulated + 16 else {
            throw PushOpenError.malformed
        }
        var recipient = try HPKE.Recipient(
            privateKey: XWingMLKEM768X25519.PrivateKey(seedRepresentation: key, publicKey: nil),
            ciphersuite: HPKE.Ciphersuite(
                kem: .XWingMLKEM768X25519, kdf: .HKDF_SHA256, aead: .chaChaPoly
            ),
            info: hybridInfo,
            encapsulatedKey: Data(bytes.prefix(encapsulated))
        )
        return try recipient.open(Data(bytes.dropFirst(encapsulated)))
    }

    /// X25519 with a fresh key, HKDF-SHA256 salted with both public keys,
    /// then ChaCha20-Poly1305: base64 of the fresh public key, the nonce, the
    /// ciphertext and the tag.
    private static func open(_ sealed: String, key: Data) throws -> Data {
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

    static func message(_ sealed: String, keys: PushKeys) throws -> PushMessage {
        try JSONDecoder().decode(PushMessage.self, from: open(sealed, keys: keys))
    }
}
