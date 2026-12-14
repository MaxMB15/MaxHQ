// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.content.Context
import android.content.Intent
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.notifications.model.TextInputNotificationResponse

/**
 * Answers a Deny pressed on a notification while the app is closed or in
 * the background, a reach request's Allow once, or an action's button with
 * what was typed in its field. It runs the app's JavaScript task of the same name,
 * starting the app's code without a screen when it isn't running, and
 * the task answers through the core as the iPhone's background answer
 * does. The service stops once the task ends, or after a minute.
 */
class DenyTask : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val extras = intent?.extras ?: return null
    // The app may be on screen when Deny is pressed from the shade.
    return HeadlessJsTaskConfig(TASK, Arguments.fromBundle(extras), TIMEOUT_MS, true)
  }

  companion object {
    private const val TAG = "MaxhqPush"

    /** The JavaScript task's name, as the app registers it. */
    const val TASK = "MaxhqDeny"

    // The answer waits up to 20 seconds for the device, after the links
    // come up, so a minute leaves room without holding the phone awake long.
    private const val TIMEOUT_MS = 60_000L

    /**
     * Starts the task for `response`, the notification's id and its data
     * as JSON. False when Android won't start it, so the press can go to
     * the app instead.
     */
    fun start(context: Context, response: NotificationResponse): Boolean {
      val request = response.notification.notificationRequest
      val intent =
        Intent(context, DenyTask::class.java).apply {
          putExtra("id", request.identifier)
          putExtra("data", request.content.body?.toString() ?: "{}")
          // Deny, Allow once, an access request's For 1 hour, or an action's button.
          putExtra("action", response.actionIdentifier)
          // A value, or why you can't, typed in the notification's field.
          (response as? TextInputNotificationResponse)?.userText?.let { putExtra("text", it) }
        }
      return try {
        context.startService(intent) ?: return false
        // Keeps the phone awake until the service runs the task, which
        // holds the same lock until it's done.
        acquireWakeLockNow(context)
        true
      } catch (error: IllegalStateException) {
        // Android didn't let the app start a service from the background.
        Log.w(TAG, "The Deny task didn't start.", error)
        false
      } catch (error: SecurityException) {
        Log.w(TAG, "The Deny task didn't start.", error)
        false
      }
    }
  }
}
