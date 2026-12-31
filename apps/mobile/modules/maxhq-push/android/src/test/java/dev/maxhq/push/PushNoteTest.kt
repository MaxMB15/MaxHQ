// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import dev.maxhq.push.PushOpenTest.Companion.hex
import dev.maxhq.push.PushOpenTest.Companion.vectors
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// What a push from maxd shows, from the data FCM hands over.
class PushNoteTest {
  private val vector = vectors().first()
  private val key = hex(vector.getString("phone_private"))
  private val data =
    mapOf(
      "c" to vector.getString("sealed"),
      "e" to "0000-attention",
      "t" to "0000-agent",
      "k" to "needs_input",
      "a" to "permission",
      "n" to "0000-note",
    )

  @Test
  fun anOpenedPushShowsWhatItSays() {
    val note = PushNote.of(data, "fallback", PushOpenTest.paired(key))
    assertEquals("0000-note", note.id)
    assertEquals("Fix the merge", note.title)
    assertEquals("Run cargo test --workspace?", note.text)
    assertEquals("maxhq on devbox", note.subtitle)
    assertEquals("needs_input", note.channel)
    assertEquals("0000-agent", note.group)
    assertEquals("permission", note.category)
    assertTrue(note.prompt)
    // The app reads the same keys an iPhone's push has, without the seal.
    val body = note.body
    assertFalse(body.has("c"))
    assertEquals("0000-attention", body.getString("e"))
    assertEquals("0000-agent", body.getString("t"))
    assertEquals("needs_input", body.getString("k"))
    assertEquals("permission", body.getString("a"))
    assertEquals("0000-note", body.getString("n"))
    val opened = body.getJSONObject("m")
    assertEquals(plain(JSONObject(vector.getString("plaintext"))), plain(opened))
  }

  @Test
  fun aPushThatWontOpenShowsThePlaceholder() {
    val wrong = key.copyOf().also { it[5] = (it[5].toInt() xor 1).toByte() }
    for (note in
      listOf(
        PushNote.of(data, "fallback", PushOpenTest.paired(null)),
        PushNote.of(data, "fallback", PushOpenTest.paired(wrong)),
        PushNote.of(data + ("c" to "not base64"), "fallback", PushOpenTest.paired(key)),
      )) {
      assertEquals("MaxHQ", note.title)
      assertEquals("An agent needs you", note.text)
      assertNull(note.subtitle)
      assertFalse(note.body.has("m"))
      // What came in the clear still points at the request.
      assertEquals("0000-attention", note.body.getString("e"))
      assertEquals("0000-note", note.id)
    }
  }

  @Test
  fun theKeyIsLeftAsItCame() {
    val copy = key.copyOf()
    PushNote.of(data, "fallback", PushOpenTest.paired(copy))
    assertEquals(key.toList(), copy.toList())
  }

  @Test
  fun aPushWithoutAnIdTakesTheFallback() {
    assertEquals("fallback", PushNote.of(data - "n", "fallback", PushOpenTest.paired(key)).id)
    assertEquals("fallback", PushNote.of(data + ("n" to ""), "fallback", PushOpenTest.paired(key)).id)
  }

  @Test
  fun otherKindsAreNotPrompts() {
    val note = PushNote.of(data - "a" - "e" + ("k" to "finished"), "fallback", PushOpenTest.paired(key))
    assertEquals("finished", note.channel)
    assertFalse(note.prompt)
    assertNull(note.category)
    assertFalse(note.body.has("e"))
  }

  @Test
  fun aReachRequestGetsAllowOnceBesideDeny() {
    fun opened(vararg ids: String) =
      JSONObject().put("options", JSONArray(ids.map { JSONObject().put("id", it).put("label", it) }))
    assertEquals("agent-reach", PushNote.categoryOf("permission", opened("allow_once", "deny")))
    assertEquals("agent-reach", PushNote.categoryOf("permission", opened("deny", "allow_once")))
    assertEquals("permission", PushNote.categoryOf("permission", opened("allow", "deny")))
    assertEquals("permission", PushNote.categoryOf("permission", opened("allow_once", "deny", "always")))
    assertEquals("permission", PushNote.categoryOf("permission", opened("deny", "deny")))
    assertEquals("permission", PushNote.categoryOf("permission", null))
    assertNull(PushNote.categoryOf(null, opened("allow_once", "deny")))
  }

  @Test
  fun anAccessRequestGetsForOneHourBetweenAllowOnceAndDeny() {
    fun opened(vararg ids: String) =
      JSONObject().put("options", JSONArray(ids.map { JSONObject().put("id", it).put("label", it) }))
    assertEquals("agent-access", PushNote.categoryOf("permission", opened("allow_once", "allow_for:60", "deny")))
    assertEquals("agent-access", PushNote.categoryOf("permission", opened("deny", "allow_for:60", "allow_once")))
    assertEquals("agent-reach", PushNote.categoryOf("permission", opened("allow_once", "deny")))
    assertEquals(
      "permission",
      PushNote.categoryOf("permission", opened("allow_once", "allow_for:60", "deny", "always")),
    )
    assertEquals("permission", PushNote.categoryOf("permission", opened("allow_once", "allow_for:30", "deny")))
    assertEquals("permission", PushNote.categoryOf("permission", opened("allow_once", "always", "deny")))
    assertNull(PushNote.categoryOf(null, opened("allow_once", "allow_for:60", "deny")))
  }

  @Test
  fun anActionKeepsTheCategoryMaxdPicked() {
    for (category in listOf("action", "action-value", "action-secret", "action-optional")) {
      assertEquals(category, PushNote.categoryOf(category, null))
    }
    assertNull(PushNote.categoryOf("action-other", null))
    val note = PushNote.of(data + ("a" to "action-value"), "fallback", PushOpenTest.paired(key))
    assertEquals("action-value", note.category)
    assertTrue(note.prompt)
  }

  @Test
  fun aRunThatWaitsKeepsItsCategoryForReject() {
    assertEquals("run-gate", PushNote.categoryOf("run-gate", null))
    val note = PushNote.of(data + ("a" to "run-gate"), "fallback", PushOpenTest.paired(key))
    assertEquals("run-gate", note.category)
  }

  @Test
  fun aMessageKeepsWhatAnActionAsks() {
    val whole = """"title":"T","body":"B","agent":"A","device":"D""""
    val message =
      PushNote.message(
        """{$whole,"action":{"need":"optional","fallback":"use the emulator","extra":1,
          "value":{"label":"Printer IP address","kind":"ip","placeholder":"192.168.1.40","x":2}}}"""
      )!!
    assertEquals(
      mapOf(
        "need" to "optional",
        "fallback" to "use the emulator",
        "value" to mapOf("label" to "Printer IP address", "kind" to "ip", "placeholder" to "192.168.1.40"),
      ),
      plain(message.getJSONObject("action")),
    )
    val bare = PushNote.message("""{$whole,"action":{"need":"required","fallback":null,"value":null}}""")!!
    assertEquals(mapOf("need" to "required"), plain(bare.getJSONObject("action")))
    assertFalse(PushNote.message("""{$whole,"action":null}""")!!.has("action"))
    assertNull(PushNote.message("""{$whole,"action":"required"}"""))
    assertNull(PushNote.message("""{$whole,"action":{"fallback":"x"}}"""))
    assertNull(PushNote.message("""{$whole,"action":{"need":"required","value":{"label":"L"}}}"""))
    assertNull(
      PushNote.message("""{$whole,"action":{"need":"required","value":{"label":"L","kind":"ip","placeholder":3}}}""")
    )
  }

  @Test
  fun aMessageKeepsOnlyWhatTheIphoneKeeps() {
    val message =
      PushNote.message(
        """{"title":"T","body":"B","agent":"A","device":"D","extra":1,
          "options":[{"id":"allow","label":"Allow","kind":"allow_once"}]}"""
      )!!
    assertEquals(setOf("title", "body", "agent", "device", "options"), message.keys().asSequence().toSet())
    assertEquals(listOf(mapOf("id" to "allow", "label" to "Allow")), plain(message.getJSONArray("options")))
  }

  @Test
  fun aMessageMissingAFieldOrOfTheWrongTypeIsRefused() {
    val whole = """"title":"T","body":"B","agent":"A","device":"D""""
    assertTrue(PushNote.message("{$whole}") != null)
    assertTrue(PushNote.message("""{$whole,"subtitle":null,"attention":null,"options":null}""") != null)
    assertNull(PushNote.message("""{"title":"T","body":"B","agent":"A"}"""))
    assertNull(PushNote.message("""{"title":1,"body":"B","agent":"A","device":"D"}"""))
    assertNull(PushNote.message("""{$whole,"subtitle":2}"""))
    assertNull(PushNote.message("""{$whole,"options":{}}"""))
    assertNull(PushNote.message("""{$whole,"options":[{"id":"x"}]}"""))
    assertNull(PushNote.message("not json"))
  }

  // JSON as plain maps and lists, which compare by value. Android's
  // org.json, which the test compiles against, has no toMap of its own.
  private fun plain(value: Any?): Any? =
    when (value) {
      is JSONObject -> value.keys().asSequence().associateWith { plain(value.get(it)) }
      is JSONArray -> (0 until value.length()).map { plain(value.get(it)) }
      else -> value
    }
}
