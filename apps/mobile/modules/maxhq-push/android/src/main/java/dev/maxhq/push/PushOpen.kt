// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import com.google.crypto.tink.subtle.Base64
import com.google.crypto.tink.subtle.ChaCha20Poly1305
import com.google.crypto.tink.subtle.Hkdf
import com.google.crypto.tink.subtle.X25519
import dev.maxhq.core.MaxhqSeal
import java.security.GeneralSecurityException

/**
 * The private keys a push may be sealed to, each 32 bytes: the X25519 key
 * the phone paired with, and the X-Wing seed an updated app makes.
 */
class PushKeys(val x25519: ByteArray?, val xwing: ByteArray?) {
  /** Writes zeros over both. */
  fun clear() {
    x25519?.fill(0)
    xwing?.fill(0)
  }
}

/**
 * Opens what maxd seals, as the iPhone's extension does. Text that starts
 * with [HYBRID] is sealed to the phone's X-Wing key, which holds against a
 * quantum computer, and the core opens it. The rest is sealed to its X25519
 * key: a fresh key, HKDF-SHA256 salted with both public keys, then
 * ChaCha20-Poly1305 with no associated data, as base64 of the fresh public
 * key, the nonce, the ciphertext and the tag. Tink's subtle primitives do
 * the work there, since Android has no X25519 or ChaCha20 of its own before
 * API 33.
 */
object PushOpen {
  /** What starts a push sealed to the X-Wing key, which base64 never holds. */
  const val HYBRID = "2."

  private val INFO = "maxhq push 1".toByteArray(Charsets.UTF_8)
  private const val KEY_SIZE = 32
  private const val NONCE_SIZE = 12
  private const val TAG_SIZE = 16

  // Tink's decoder lets some stray characters through, and iOS takes only
  // padded standard base64, so both refuse the same text.
  private val BASE64 = Regex("^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$")

  /**
   * The plaintext of [sealed] under the phone's private keys, or null when
   * it won't open. [hybrid] opens the bytes of an X-Wing seal with its
   * seed, which the tests stand in for, since the core runs only on Android.
   */
  fun open(
    sealed: String,
    keys: PushKeys,
    hybrid: (ByteArray, ByteArray) -> ByteArray? = { seed, bytes -> MaxhqSeal.openPush(seed, bytes) },
  ): ByteArray? {
    if (sealed.startsWith(HYBRID)) {
      val seed = keys.xwing ?: return null
      return decode(sealed.substring(HYBRID.length))?.let { hybrid(seed, it) }
    }
    return keys.x25519?.let { key -> decode(sealed)?.let { openX25519(it, key) } }
  }

  private fun decode(text: String): ByteArray? {
    if (!BASE64.matches(text)) return null
    return try {
      Base64.decode(text)
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  private fun openX25519(bytes: ByteArray, phonePrivate: ByteArray): ByteArray? {
    if (bytes.size <= KEY_SIZE + NONCE_SIZE + TAG_SIZE) return null
    val freshPublic = bytes.copyOfRange(0, KEY_SIZE)
    var shared: ByteArray? = null
    var key: ByteArray? = null
    return try {
      val phonePublic = X25519.publicFromPrivate(phonePrivate)
      shared = X25519.computeSharedSecret(phonePrivate, freshPublic)
      key = Hkdf.computeHkdf("HMACSHA256", shared, freshPublic + phonePublic, INFO, KEY_SIZE)
      ChaCha20Poly1305(key).decrypt(bytes.copyOfRange(KEY_SIZE, bytes.size), ByteArray(0))
    } catch (_: GeneralSecurityException) {
      null
    } catch (_: IllegalArgumentException) {
      null
    } finally {
      shared?.fill(0)
      key?.fill(0)
    }
  }
}
