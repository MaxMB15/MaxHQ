// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private const val QUALITY = 70

/**
 * The length of the video at [path] in milliseconds, and a small picture
 * from near its start as a `data:` URL, within [edge] pixels either way.
 */
internal fun videoLook(path: String, edge: Int): Map<String, Any> {
  val video = MediaMetadataRetriever()
  try {
    video.setDataSource(path)
    val length =
      video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
    // The first frame is often black, as a recording starts. The time is in microseconds.
    val frame = video.getFrameAtTime(min(1000L, length / 2) * 1000) ?: throw NoPosterException()
    val scale = min(1f, edge.toFloat() / max(frame.width, frame.height))
    val poster =
      Bitmap.createScaledBitmap(
        frame,
        max(1, (frame.width * scale).roundToInt()),
        max(1, (frame.height * scale).roundToInt()),
        true,
      )
    val jpeg = ByteArrayOutputStream()
    poster.compress(Bitmap.CompressFormat.JPEG, QUALITY, jpeg)
    val bytes = Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
    return mapOf("length" to length.toDouble(), "poster" to "data:image/jpeg;base64,$bytes")
  } finally {
    video.release()
  }
}

private class NoPosterException : CodedException("The video's picture can't be read.")
