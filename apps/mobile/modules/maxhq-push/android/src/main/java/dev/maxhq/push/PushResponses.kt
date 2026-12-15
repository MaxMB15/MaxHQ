// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.interfaces.PresentationDelegate

/**
 * expo-notifications' receiver for what its notifications do, with two
 * changes so Deny answers from the notification as on an iPhone. Its
 * manifest entry outranks expo's own, so expo sends every event here.
 *
 * A Deny that doesn't open the app, or a reach or access request's Allow
 * once or an access request's For 1 hour, or an action's button, or Reject
 * on a run that waits for your review, goes
 * to [DenyTask], which answers through the app's code in the background,
 * and the notification goes,
 * as an iPhone's does once a button is pressed. If the task can't start,
 * the press goes to the app as before, and the app answers it when it
 * next opens.
 *
 * Each button on Android 12 and later asks for the phone to be unlocked
 * first, as Deny does on an iPhone. Before 12 Android has no such ask, so
 * the app's category opens the app for Deny there, which unlocks the phone
 * on the way.
 */
open class PushResponses : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Unlocked(context) else super.getPresentationDelegate(context)

  override fun onReceiveNotificationResponse(context: Context, intent: Intent) {
    val response = getNotificationResponseFromBroadcastIntent(intent)
    if (isBackgroundAnswer(response) && DenyTask.start(context, response)) {
      getPresentationDelegate(context).dismissNotifications(listOf(response.notification.notificationRequest.identifier))
      return
    }
    super.onReceiveNotificationResponse(context, intent)
  }

  /** Presents expo's notification with each button behind the lock. */
  private class Unlocked(context: Context) : ExpoPresentationDelegate(context) {
    override suspend fun createNotification(
      notification: Notification,
      notificationBehavior: NotificationBehaviorRecord?,
    ): android.app.Notification {
      val built = super.createNotification(notification, notificationBehavior)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        built.actions =
          built.actions
            ?.map { android.app.Notification.Action.Builder(it).setAuthenticationRequired(true).build() }
            ?.toTypedArray()
      }
      return built
    }
  }

  companion object {
    /** The Deny button's identifier, as the app's category names it. */
    internal const val DENY = "deny"

    /** A reach or access request's Allow once button, which answers the same way. */
    internal const val ALLOW_ONCE = "allow_once"

    /** An access request's For 1 hour button, which answers the same way. */
    internal const val FOR_HOUR = "allow_for:60"

    /**
     * An action's buttons that answer the same way: Done, Send and Can't
     * do it with what was typed in their field, Use the fallback now, and
     * Remind me. Open, for a secret, opens the app instead.
     */
    internal val ACTION_BUTTONS =
      setOf("action-done", "action-send", "action-cant", "action-fallback", "action-remind")

    /** Reject on a run that waits for your review, which answers the same way. */
    internal const val RUN_GATE_REJECT = "run-gate-reject"

    /** The buttons that answer without opening the app. */
    private val IN_PLACE = setOf(DENY, ALLOW_ONCE, FOR_HOUR, RUN_GATE_REJECT) + ACTION_BUTTONS

    internal fun isBackgroundAnswer(response: NotificationResponse): Boolean =
      response.actionIdentifier in IN_PLACE && !response.action.opensAppToForeground()
  }
}
