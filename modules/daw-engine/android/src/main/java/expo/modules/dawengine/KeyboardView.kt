package expo.modules.dawengine

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Multi-touch piano keyboard, drawn and touch-handled natively like the pad grid: a key press
 * goes straight to the engine through JNI without touching JavaScript. Sliding a finger glides
 * between keys. Velocity comes from how far down the key you touch (lower = louder).
 */
@SuppressLint("ViewConstructor")
class KeyboardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var slot: Int = 0
  var baseNote: Int = 48  // lowest C shown
    set(value) {
      if (field != value) {
        releaseAll()
        field = value
        invalidate()
      }
    }
  var octaves: Int = 2
    set(value) {
      field = value.coerceIn(1, 4)
      requestLayout()
      invalidate()
    }

  private val pointerNote = HashMap<Int, Int>()
  private val held = IntArray(128)
  private val density = resources.displayMetrics.density
  private val white = Paint(Paint.ANTI_ALIAS_FLAG)
  private val black = Paint(Paint.ANTI_ALIAS_FLAG)
  private val label = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(110, 110, 120)
    textSize = 10f * density
    textAlign = Paint.Align.CENTER
  }
  private val rect = RectF()

  private val whiteSteps = intArrayOf(0, 2, 4, 5, 7, 9, 11)
  private val blackAfterWhite = booleanArrayOf(true, true, false, true, true, true, false)

  init {
    setWillNotDraw(false)
    isClickable = true
  }

  private val whiteCount get() = octaves * 7 + 1
  private fun whiteWidth() = width.toFloat() / whiteCount

  private fun whiteNote(i: Int) = baseNote + (i / 7) * 12 + whiteSteps[i % 7]

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val ww = whiteWidth()
    val h = height.toFloat()
    val gap = 1.5f * density
    val r = 4f * density
    for (i in 0 until whiteCount) {
      val note = whiteNote(i)
      white.color = if (held[note.coerceIn(0, 127)] > 0) Color.rgb(255, 92, 51) else Color.rgb(232, 232, 236)
      rect.set(i * ww + gap / 2, 0f, (i + 1) * ww - gap / 2, h)
      canvas.drawRoundRect(rect, r, r, white)
      if ((note - baseNote) % 12 == 0) canvas.drawText("C${note / 12 - 1}", i * ww + ww / 2, h - 8 * density, label)
    }
    val bw = ww * 0.62f
    val bh = h * 0.6f
    for (i in 0 until whiteCount - 1) {
      if (!blackAfterWhite[i % 7]) continue
      val note = whiteNote(i) + 1
      black.color = if (held[note.coerceIn(0, 127)] > 0) Color.rgb(255, 92, 51) else Color.rgb(30, 30, 34)
      val cx = (i + 1) * ww
      rect.set(cx - bw / 2, 0f, cx + bw / 2, bh)
      canvas.drawRoundRect(rect, r, r, black)
    }
  }

  private fun noteAt(x: Float, y: Float): Int {
    val ww = whiteWidth()
    if (ww <= 0) return -1
    val bw = ww * 0.62f
    if (y < height * 0.6f) {
      for (i in 0 until whiteCount - 1) {
        if (!blackAfterWhite[i % 7]) continue
        val cx = (i + 1) * ww
        if (x >= cx - bw / 2 && x <= cx + bw / 2) return whiteNote(i) + 1
      }
    }
    val i = (x / ww).toInt().coerceIn(0, whiteCount - 1)
    return whiteNote(i)
  }

  private fun velocityAt(y: Float) = (0.45f + 0.55f * (y / height.coerceAtLeast(1))).coerceIn(0.1f, 1f)

  private fun press(pointerId: Int, note: Int, velocity: Float) {
    if (note !in 0..127) return
    DawNative.nativeNoteOn(slot, note, velocity)
    pointerNote[pointerId] = note
    held[note]++
  }

  private fun release(pointerId: Int) {
    val note = pointerNote.remove(pointerId) ?: return
    held[note] = maxOf(0, held[note] - 1)
    if (held[note] == 0) DawNative.nativeNoteOff(slot, note)
  }

  private fun releaseAll() {
    pointerNote.keys.toList().forEach { release(it) }
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
        val i = event.actionIndex
        press(event.getPointerId(i), noteAt(event.getX(i), event.getY(i)), velocityAt(event.getY(i)))
        parent?.requestDisallowInterceptTouchEvent(true)
        invalidate()
      }
      MotionEvent.ACTION_MOVE -> {
        var changed = false
        for (i in 0 until event.pointerCount) {
          val id = event.getPointerId(i)
          val current = pointerNote[id] ?: continue
          val note = noteAt(event.getX(i), event.getY(i))
          if (note != current && note in 0..127) {
            release(id)
            press(id, note, velocityAt(event.getY(i)))
            changed = true
          }
        }
        if (changed) invalidate()
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
        release(event.getPointerId(event.actionIndex))
        invalidate()
      }
      MotionEvent.ACTION_CANCEL -> {
        releaseAll()
        invalidate()
      }
    }
    return true
  }

  override fun onDetachedFromWindow() {
    releaseAll()
    super.onDetachedFromWindow()
  }
}
