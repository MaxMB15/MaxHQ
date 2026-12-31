// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.core

import android.util.Log

/**
 * The core's own opening of a push sealed to the phone's X-Wing key, since
 * Android has no ML-KEM an app can call on the versions MaxHQ runs on. The
 * push service calls it, maybe before anything else loaded the core.
 */
object MaxhqSeal {
  private const val TAG = "MaxhqSeal"

  private val loaded =
    try {
      System.loadLibrary("maxhq-core")
      true
    } catch (error: LinkageError) {
      Log.w(TAG, "The core didn't load.", error)
      false
    }

  /** The message in [sealed], opened with the X-Wing seed [seed], or null when it won't open. */
  fun openPush(seed: ByteArray, sealed: ByteArray): ByteArray? =
    if (loaded) nativeOpenPush(seed, sealed) else null

  // Implemented in cpp-adapter.cpp, and ultimately crates/mobile.
  @JvmStatic private external fun nativeOpenPush(seed: ByteArray, sealed: ByteArray): ByteArray?
}
