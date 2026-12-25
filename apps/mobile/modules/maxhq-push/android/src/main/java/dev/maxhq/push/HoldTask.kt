// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.content.Context
import android.content.Intent
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Keeps the app's JavaScript and its timers running for a moment once you
 * lock the phone or leave the app, while a message or an answer is still on
 * its way. It runs the app's JavaScript task of the same name, which ends
 * when nothing is on its way any more. The service stops once the task ends,
 * or after a minute. It starts while the app is on screen, which needs no
 * permission.
 */
class HoldTask : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig(TASK, Arguments.createMap(), TIMEOUT_MS, true)

  companion object {
    private const val TAG = "MaxhqPush"

    /** The JavaScript task's name, as the app registers it. */
    const val TASK = "MaxhqHold"

    // The app gives up on what it holds this for after 25 seconds.
    private const val TIMEOUT_MS = 60_000L

    /** Starts the task, unless Android won't have it, as from the background. */
    fun start(context: Context) {
      try {
        context.startService(Intent(context, HoldTask::class.java))
      } catch (error: IllegalStateException) {
        Log.w(TAG, "The hold task didn't start.", error)
      } catch (error: SecurityException) {
        Log.w(TAG, "The hold task didn't start.", error)
      }
    }
  }
}
