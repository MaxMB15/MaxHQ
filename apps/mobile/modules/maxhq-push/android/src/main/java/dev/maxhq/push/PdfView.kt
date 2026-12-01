// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

package dev.maxhq.push

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.LruCache
import android.util.SizeF
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.OverScroller
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A PDF on Android, whose web view can't draw one, through the system's
 * PdfRenderer. The pages sit one under another at the view's width, a
 * finger scrolls and flings them, a pinch zooms from 1 to 5 times about
 * the fingers, and a double tap zooms in on the spot or back out. Each
 * page is drawn once at the view's width and kept while memory allows;
 * once a zoom settles, the part on screen is drawn again at that zoom so
 * the text stays sharp. A file that won't open, such as one with a
 * password, sends onError, and the app says so in the view's place.
 */
@SuppressLint("ViewConstructor")
class PdfView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onError by EventDispatcher()

  // A renderer and its pages take one caller at a time, so every use of
  // them is on this thread, in order.
  private val worker: ExecutorService = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())

  // The worker's alone.
  private var renderer: PdfRenderer? = null
  private var descriptor: ParcelFileDescriptor? = null

  // The main thread's from here on.
  private var source: String? = null

  // Counts the files opened, so a page drawn for an earlier one is dropped.
  private var opened = 0
  private var sizes: List<SizeF> = emptyList()
  private val gap = GAP_DP * resources.displayMetrics.density

  // Each page's top and height at a zoom of 1, and the whole column's
  // height, in pixels for the width they were laid out at.
  private var tops = FloatArray(0)
  private var heights = FloatArray(0)
  private var column = 0f
  private var laidOutWidth = 0

  private var zoom = 1f

  // How far the zoomed column has scrolled, in pixels.
  private var scrollLeft = 0f
  private var scrollTop = 0f

  // The pages read for the worker to skip a page that left the screen.
  @Volatile private var wantedFirst = 0
  @Volatile private var wantedLast = -1

  private val pages =
    object : LruCache<Int, Bitmap>(cacheBytes()) {
      override fun sizeOf(key: Int, value: Bitmap) = value.byteCount
    }
  private val pending = HashSet<Int>()
  private var sharp: List<Patch> = emptyList()
  private var sharpZoom = 0f

  private val paper = Paint().apply { color = Color.WHITE }
  private val smooth = Paint(Paint.FILTER_BITMAP_FLAG)

  private val scroller = OverScroller(context)
  private val settle = Runnable { sharpen() }

  private val scaler =
    ScaleGestureDetector(
      context,
      object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
          zoomAbout(zoom * detector.scaleFactor, detector.focusX, detector.focusY)
          return true
        }
      },
    ).apply {
      // A double tap zooms by steps, so a tap and a drag doesn't zoom too.
      isQuickScaleEnabled = false
    }

  private val gestures =
    GestureDetector(
      context,
      object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent): Boolean {
          scroller.forceFinished(true)
          return true
        }

        override fun onScroll(
          first: MotionEvent?,
          event: MotionEvent,
          distanceX: Float,
          distanceY: Float,
        ): Boolean {
          if (scaler.isInProgress) return false
          moveTo(scrollLeft + distanceX, scrollTop + distanceY)
          return true
        }

        override fun onFling(
          first: MotionEvent?,
          event: MotionEvent,
          velocityX: Float,
          velocityY: Float,
        ): Boolean {
          if (scaler.isInProgress) return false
          scroller.fling(
            scrollLeft.roundToInt(),
            scrollTop.roundToInt(),
            -velocityX.roundToInt(),
            -velocityY.roundToInt(),
            0,
            maxLeft().roundToInt(),
            0,
            maxTop().roundToInt(),
          )
          postInvalidateOnAnimation()
          return true
        }

        override fun onDoubleTap(event: MotionEvent): Boolean {
          zoomAbout(if (zoom > 1.01f) 1f else DOUBLE_TAP_ZOOM, event.x, event.y)
          settleSoon()
          return true
        }
      },
    )

  init {
    setWillNotDraw(false)
  }

  /** Opens the PDF at a file URI, in place of the one shown. */
  fun open(uri: String) {
    if (uri == source || worker.isShutdown) return
    source = uri
    val file = ++opened
    sizes = emptyList()
    pages.evictAll()
    pending.clear()
    sharp = emptyList()
    zoom = 1f
    scrollLeft = 0f
    scrollTop = 0f
    layOut()
    invalidate()
    run {
      closeDocument()
      try {
        val path = Uri.parse(uri).path ?: throw IllegalArgumentException("Not a file: $uri")
        val read = ParcelFileDescriptor.open(File(path), ParcelFileDescriptor.MODE_READ_ONLY)
        val document =
          try {
            PdfRenderer(read)
          } catch (error: Exception) {
            read.close()
            throw error
          }
        descriptor = read
        renderer = document
        val measured =
          (0 until document.pageCount).map { index ->
            val page = document.openPage(index)
            try {
              SizeF(page.width.toFloat(), page.height.toFloat())
            } finally {
              page.close()
            }
          }
        main.post {
          if (file != opened) return@post
          sizes = measured
          layOut()
          invalidate()
        }
      } catch (error: Exception) {
        // A damaged file, one with a password, or one that's gone.
        closeDocument()
        main.post { if (file == opened) onError(mapOf("message" to (error.message ?: error.javaClass.simpleName))) }
      }
    }
  }

  /** Lets the file and every page go, once the view is gone. */
  fun close() {
    opened++
    main.removeCallbacksAndMessages(null)
    run { closeDocument() }
    worker.shutdown()
    pages.evictAll()
    sharp = emptyList()
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    // Keeps the same part of the document in view across a turn of the phone.
    val share = if (column > 0f) scrollTop / (column * zoom) else 0f
    layOut()
    scrollTop = share * column * zoom
    clamp()
    invalidate()
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      // The view takes the gesture whole, rather than a scroll view around it.
      parent?.requestDisallowInterceptTouchEvent(true)
      main.removeCallbacks(settle)
    }
    scaler.onTouchEvent(event)
    gestures.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      if (scroller.isFinished) settleSoon()
    }
    return true
  }

  override fun computeScroll() {
    if (!scroller.computeScrollOffset()) return
    moveTo(scroller.currX.toFloat(), scroller.currY.toFloat())
    if (scroller.isFinished) settleSoon() else postInvalidateOnAnimation()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (sizes.isEmpty() || width == 0) return
    val first = pageAt(scrollTop / zoom)
    val last = pageAt((scrollTop + height) / zoom)
    wantedFirst = first
    wantedLast = last
    canvas.save()
    canvas.translate(-scrollLeft, -scrollTop)
    val place = RectF()
    for (index in first..last) {
      place.set(0f, tops[index] * zoom, width * zoom, (tops[index] + heights[index]) * zoom)
      canvas.drawRect(place, paper)
      val drawn = pages.get(index)
      if (drawn != null) canvas.drawBitmap(drawn, null, place, smooth) else draw(index)
    }
    if (sharpZoom == zoom) for (patch in sharp) canvas.drawBitmap(patch.bitmap, null, patch.place, null)
    canvas.restore()
  }

  // The page at `y` down the column at a zoom of 1, or the nearest one.
  private fun pageAt(y: Float): Int {
    var low = 0
    var high = tops.size - 1
    while (low < high) {
      val middle = (low + high + 1) / 2
      if (tops[middle] <= y) low = middle else high = middle - 1
    }
    return low
  }

  private fun layOut() {
    val count = sizes.size
    tops = FloatArray(count)
    heights = FloatArray(count)
    var y = gap
    for (index in 0 until count) {
      val size = sizes[index]
      tops[index] = y
      heights[index] = width * size.height / max(size.width, 1f)
      y += heights[index] + gap
    }
    column = if (count > 0) y else 0f
    if (width != laidOutWidth) {
      laidOutWidth = width
      pages.evictAll()
      sharp = emptyList()
    }
  }

  private fun maxLeft() = max(0f, width * zoom - width)

  private fun maxTop() = max(0f, column * zoom - height)

  private fun clamp() {
    scrollLeft = scrollLeft.coerceIn(0f, maxLeft())
    scrollTop = scrollTop.coerceIn(0f, maxTop())
  }

  private fun moveTo(left: Float, top: Float) {
    scrollLeft = left
    scrollTop = top
    clamp()
    invalidate()
  }

  // Zooms to `target`, keeping the point under `x`, `y` where it is.
  private fun zoomAbout(target: Float, x: Float, y: Float) {
    val next = target.coerceIn(1f, MOST_ZOOM)
    if (next == zoom) return
    val ratio = next / zoom
    scrollLeft = (scrollLeft + x) * ratio - x
    scrollTop = (scrollTop + y) * ratio - y
    zoom = next
    clamp()
    invalidate()
  }

  private fun settleSoon() {
    main.removeCallbacks(settle)
    main.postDelayed(settle, SETTLE_MS)
  }

  // Draws page `index` at the view's width, unless it's on its way.
  private fun draw(index: Int) {
    if (!pending.add(index)) return
    val file = opened
    val wide = width
    run {
      val drawn = if (index in wantedFirst - 1..wantedLast + 1) page(index, wide) else null
      main.post {
        if (file != opened) return@post
        pending.remove(index)
        if (drawn != null && wide == width) {
          pages.put(index, drawn)
          invalidate()
        }
      }
    }
  }

  // The worker's: page `index` drawn `wide` pixels across.
  private fun page(index: Int, wide: Int): Bitmap? {
    val document = renderer ?: return null
    val page = document.openPage(index)
    try {
      val tall = max(1, (wide.toFloat() * page.height / max(page.width, 1)).roundToInt())
      val bitmap = Bitmap.createBitmap(max(wide, 1), tall, Bitmap.Config.ARGB_8888)
      bitmap.eraseColor(Color.WHITE)
      page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
      return bitmap
    } finally {
      page.close()
    }
  }

  // Once a zoom past 1 settles, draws what's on screen again at that zoom.
  private fun sharpen() {
    if (zoom <= 1.01f || sizes.isEmpty() || width == 0 || height == 0) {
      sharp = emptyList()
      return
    }
    if (sharpZoom == zoom && sharp.isNotEmpty() && sharp.all { it.covers(scrollLeft, scrollTop, width, height) }) return
    val file = opened
    val at = zoom
    val screen = RectF(scrollLeft, scrollTop, scrollLeft + width, scrollTop + height)
    val wanted =
      (pageAt(scrollTop / zoom)..pageAt((scrollTop + height) / zoom)).mapNotNull { index ->
        val place = RectF(0f, tops[index] * at, width * at, (tops[index] + heights[index]) * at)
        val shown = RectF()
        if (shown.setIntersect(place, screen) && shown.width() >= 1f && shown.height() >= 1f) {
          Triple(index, place, shown)
        } else {
          null
        }
      }
    run {
      val document = renderer ?: return@run
      val patches =
        wanted.map { (index, place, shown) ->
          val bitmap =
            Bitmap.createBitmap(shown.width().roundToInt(), shown.height().roundToInt(), Bitmap.Config.ARGB_8888)
          bitmap.eraseColor(Color.WHITE)
          val page = document.openPage(index)
          try {
            val scale = place.width() / max(page.width, 1)
            val matrix = Matrix()
            matrix.setScale(scale, scale)
            matrix.postTranslate(place.left - shown.left, place.top - shown.top)
            page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          } finally {
            page.close()
          }
          Patch(bitmap, shown)
        }
      main.post {
        if (file != opened || at != zoom) return@post
        sharp = patches
        sharpZoom = at
        invalidate()
      }
    }
  }

  // Runs `work` on the worker, unless the view has gone.
  private fun run(work: () -> Unit) {
    try {
      worker.execute(work)
    } catch (_: RejectedExecutionException) {
      // Closed: nothing is left to draw.
    }
  }

  // The worker's.
  private fun closeDocument() {
    renderer?.close()
    renderer = null
    descriptor?.close()
    descriptor = null
  }

  /** A part of the screen drawn at a zoom, and where it sits in the zoomed column. */
  private class Patch(val bitmap: Bitmap, val place: RectF) {
    fun covers(left: Float, top: Float, width: Int, height: Int): Boolean =
      place.left <= left && place.top <= top && place.right >= left + width && place.bottom >= top + height
  }

  private companion object {
    const val GAP_DP = 8f
    const val MOST_ZOOM = 5f
    const val DOUBLE_TAP_ZOOM = 2.5f
    const val SETTLE_MS = 150L

    // An eighth of what the app may use, and at least room for a few pages.
    fun cacheBytes(): Int = max(Runtime.getRuntime().maxMemory() / 8, 24L * 1024 * 1024).toInt()
  }
}
