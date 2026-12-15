// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * What a push from maxd shows, worked out from its FCM data. maxd sends
 * every value as a string: the sealed message under "c", the request
 * under "e", the agent under "t", the kind under "k", "permission" under
 * "a" when the push gets its Deny button, or an action's category, and the
 * notification's id under "n". A permission push whose choices are a reach
 * request's gets Allow once beside Deny, and one whose choices are an
 * access request's gets For 1 hour too. An action's push keeps the
 * category maxd picked by what the action asks, and so does a run that
 * waits for your review, whose category has Reject. The app reads the same
 * keys as an iPhone's push, with what opened under "m", so one set of
 * listeners serves both.
 */
data class PushNote(
  /** The notification's id, so a reminder takes the place of the first. */
  val id: String,
  val title: String,
  val text: String,
  val subtitle: String?,
  /** What the app reads back when the notification comes or is tapped. */
  val body: JSONObject,
  /** The channel, one per push kind, which the app makes. */
  val channel: String?,
  /** The agent, so each agent's notifications sit together. */
  val group: String?,
  /** The category whose buttons the notification shows. */
  val category: String?,
  /** Whether it waits on you, which gets it sound and a heads-up. */
  val prompt: Boolean,
) {
  companion object {
    /** What shows when the message won't open, as maxd writes for an iPhone. */
    const val TITLE = "MaxHQ"
    const val TEXT = "An agent needs you"

    /** The kind that waits on you. */
    const val PROMPT = "needs_input"

    /** The category with the Deny button, as maxd and the app name it. */
    const val PERMISSION = "permission"

    /**
     * The category with Allow once beside Deny, for a request to reach
     * another agent, as the app names it.
     */
    const val REACH = "agent-reach"

    /** A reach request's two choices, which maxd sends and nothing else. */
    private val REACH_CHOICES = setOf("allow_once", "deny")

    /**
     * The category with Allow once, For 1 hour and Deny, for a request for
     * access an agent doesn't have, as the app names it.
     */
    const val ACCESS = "agent-access"

    /** An access request's three choices, which maxd sends and nothing else. */
    private val ACCESS_CHOICES = setOf("allow_once", "allow_for:60", "deny")

    /**
     * The categories of an action's push, as maxd and the app name them:
     * Done, a field for a plain value, Open for a secret, and the fallback
     * for an optional action.
     */
    private val ACTIONS = setOf("action", "action-value", "action-secret", "action-optional")

    /** The category of a run that waits for your review, with Reject, as maxd and the app name it. */
    const val RUN_GATE = "run-gate"

    private val CLEAR = listOf("e", "t", "k", "a", "n")

    /**
     * The note for a push's [data], opened with [key] when there is one.
     * [fallbackId] stands in for a push without an id.
     */
    fun of(data: Map<String, String>, fallbackId: String, key: ByteArray?): PushNote {
      val opened =
        key?.let { phone -> data["c"]?.let { PushOpen.open(it, phone) } }?.let { plain ->
          try {
            message(String(plain, Charsets.UTF_8))
          } finally {
            plain.fill(0)
          }
        }
      val body = JSONObject()
      for (name in CLEAR) data[name]?.let { body.put(name, it) }
      opened?.let { body.put("m", it) }
      val kind = data["k"]?.takeIf { it.isNotEmpty() }
      return PushNote(
        id = data["n"]?.takeIf { it.isNotEmpty() } ?: fallbackId,
        title = opened?.getString("title") ?: TITLE,
        text = opened?.getString("body") ?: TEXT,
        subtitle = opened?.takeIf { it.has("subtitle") }?.getString("subtitle")?.ifEmpty { null },
        body = body,
        channel = kind,
        group = data["t"]?.takeIf { it.isNotEmpty() },
        category = categoryOf(data["a"], opened),
        prompt = kind == PROMPT,
      )
    }

    /**
     * The category for a push maxd marks [a], with its [opened] message:
     * [REACH] for a permission push whose choices are a reach request's,
     * [ACCESS] for one whose choices are an access request's, [PERMISSION]
     * for another permission push, an action's or a run gate's as maxd
     * marks it, and none for the rest.
     */
    internal fun categoryOf(a: String?, opened: JSONObject?): String? {
      if (a in ACTIONS || a == RUN_GATE) return a
      if (a != PERMISSION) return null
      val options = opened?.optJSONArray("options") ?: return PERMISSION
      val ids = (0 until options.length()).map { options.optJSONObject(it)?.optString("id") }
      fun are(choices: Set<String>) = ids.size == choices.size && ids.toSet() == choices
      return when {
        are(REACH_CHOICES) -> REACH
        are(ACCESS_CHOICES) -> ACCESS
        else -> PERMISSION
      }
    }

    /**
     * The opened message with only the fields the iPhone's extension
     * keeps, or null when one it needs is missing or of the wrong type.
     * Both phones then hand the app the same thing.
     */
    internal fun message(plain: String): JSONObject? {
      try {
        val read = JSONObject(plain)
        val kept = JSONObject()
        for (name in listOf("title", "body", "agent", "device")) {
          kept.put(name, read.get(name) as? String ?: return null)
        }
        for (name in listOf("subtitle", "attention")) {
          if (!read.isNull(name)) kept.put(name, read.get(name) as? String ?: return null)
        }
        if (!read.isNull("options")) {
          val options = read.get("options") as? JSONArray ?: return null
          val choices = JSONArray()
          for (index in 0 until options.length()) {
            val option = options.get(index) as? JSONObject ?: return null
            choices.put(
              JSONObject()
                .put("id", option.get("id") as? String ?: return null)
                .put("label", option.get("label") as? String ?: return null)
            )
          }
          kept.put("options", choices)
        }
        if (!read.isNull("action")) {
          kept.put("action", action(read.get("action") as? JSONObject ?: return null) ?: return null)
        }
        return kept
      } catch (_: JSONException) {
        return null
      }
    }

    /**
     * What an action's push says of it, as the iPhone's extension keeps it:
     * whether the agent waits for it, its fallback, and the value it asks
     * for, or null when a field is of the wrong type. The app checks a
     * value typed in the notification against its kind before it goes.
     */
    private fun action(read: JSONObject): JSONObject? {
      val kept = JSONObject().put("need", read.get("need") as? String ?: return null)
      if (!read.isNull("fallback")) kept.put("fallback", read.get("fallback") as? String ?: return null)
      if (!read.isNull("value")) {
        val value = read.get("value") as? JSONObject ?: return null
        val asked =
          JSONObject()
            .put("label", value.get("label") as? String ?: return null)
            .put("kind", value.get("kind") as? String ?: return null)
        if (!value.isNull("placeholder")) {
          asked.put("placeholder", value.get("placeholder") as? String ?: return null)
        }
        kept.put("value", asked)
      }
      return kept
    }
  }
}
