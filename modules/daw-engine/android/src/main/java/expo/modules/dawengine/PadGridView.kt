package expo.modules.dawengine

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * 4x4 pad grid drawn and touch-handled entirely in native code.
 *
 * A touch goes: Android input -> onTouchEvent (UI thread) -> JNI noteOn -> lock-free queue ->
 * audio thread. JavaScript is never on that path, so a busy JS thread or a React re-render
 * cannot delay a hit. JS only receives an `onPadDown` event afterwards, for UI (selection).
 *
 * Pad numbering follows the MPC layout: pad 1 is bottom-left, pad 16 is top-right.
 */
@SuppressLint("ViewConstructor")
class PadGridView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPadDown by EventDispatcher()
  private val onPadUp by EventDispatcher()

  var labels: List<String> = emptyList()
    set(value) { field = value; invalidate() }
  var selectedPad: Int = -1
    set(value) { field = value; invalidate() }
  var haptics: Boolean = false
  /** Track slot whose sampler these pads play. Pad i sends MIDI note 36 + i. */
  var slot: Int = 0
  /** Pad light colors ("#rrggbb", "" = none) and modes (0 normal, 1 off, 2 dim, 3 bright, 4 next). */
  var lightColors: List<String> = emptyList()
    set(value) { field = value; invalidate() }
  var lightModes: List<Int> = emptyList()
    set(value) { field = value; invalidate() }
  /** Status badge per pad (top right): "" | "sample" | "kit" | "slice:N". */
  var badges: List<String> = emptyList()
    set(value) { field = value; invalidate() }
  /** true: touches only send events (JS decides what plays), e.g. in Chop Mode. */
  var muted: Boolean = false

  private val pressedCount = IntArray(DawNative.NUM_PADS)
  private val pointerPad = HashMap<Int, Int>()
  private val rects = Array(DawNative.NUM_PADS) { RectF() }

  private val density = resources.displayMetrics.density
  private val padPaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val outlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 2.5f * density
    color = Color.WHITE
  }
  private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(220, 255, 255, 255)
    textSize = 12f * density
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  }
  private val badgeRect = RectF()
  private val badgeBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(107, 0, 0, 0) }
  private val badgePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.WHITE
    textSize = 10f * resources.displayMetrics.density
    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
  }
  private val numberPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(120, 255, 255, 255)
    textSize = 10f * density
  }

  init {
    setWillNotDraw(false)
    isClickable = true
    isHapticFeedbackEnabled = true
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val gap = 8f * density
    val cell = minOf((w - gap * 5) / 4f, (h - gap * 5) / 4f)
    val offsetX = (w - (cell * 4 + gap * 5)) / 2f
    val offsetY = (h - (cell * 4 + gap * 5)) / 2f
    for (pad in 0 until DawNative.NUM_PADS) {
      val col = pad % 4
      val rowFromBottom = pad / 4
      val row = 3 - rowFromBottom
      val left = offsetX + gap + col * (cell + gap)
      val top = offsetY + gap + row * (cell + gap)
      rects[pad].set(left, top, left + cell, top + cell)
    }
  }

  // MIDI controllers light the pads they play (like MPC hardware).
  private val extListener: () -> Unit = { invalidate() }
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ExtNotes.listen(extListener)
  }
  override fun onDetachedFromWindow() {
    ExtNotes.unlisten(extListener)
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val radius = 10f * density
    for (pad in 0 until DawNative.NUM_PADS) {
      val r = rects[pad]
      val label = labels.getOrNull(pad).orEmpty()
      val mode = lightModes.getOrNull(pad) ?: 0
      val light = lightColors.getOrNull(pad).orEmpty().let { runCatching { Color.parseColor(it) }.getOrNull() }
      padPaint.color = when {
        pressedCount[pad] > 0 || ExtNotes.isLit(slot, DawNative.PAD_BASE_NOTE + pad) -> light ?: Color.rgb(255, 92, 51)
        mode == 3 && light != null -> light
        mode == 2 && light != null -> dim(light)
        mode == 1 -> colEmpty
        mode == 4 -> colNext
        label.isNotEmpty() -> colLoaded
        else -> colEmpty
      }
      canvas.drawRoundRect(r, radius, radius, padPaint)
      outlinePaint.color = colOutline
      if (pad == selectedPad || mode == 4) canvas.drawRoundRect(r, radius, radius, outlinePaint)
      // Text: white on colours and dark greys, near-black on light greys (as the web pads).
      val ink = if (isLight(padPaint.color)) Color.rgb(20, 20, 24) else Color.WHITE
      textPaint.color = ink
      textPaint.alpha = 220
      numberPaint.color = ink
      numberPaint.alpha = if (mode == 1) 50 else 140
      // Pad number, then the MIDI note it answers (chromatic from 36; 60 = C4, as the piano roll).
      val note = DawNative.PAD_BASE_NOTE + pad
      canvas.drawText("A%02d  %s%d".format(pad + 1, NOTE_NAMES[note % 12], note / 12 - 1), r.left + 8 * density, r.top + 16 * density, numberPaint)
      val badge = if (label.isNotEmpty()) badges.getOrNull(pad).orEmpty() else ""
      if (badge.isNotEmpty()) {
        // Symbol: ✂ + number for a slice, ∿ for a whole sample, a drum for a kit sound.
        val text = when {
          badge.startsWith("slice:") -> "\u2702" + badge.removePrefix("slice:")
          badge == "kit" -> "\uD83E\uDD41" // drum
          else -> "\u223F"
        }
        val tw = badgePaint.measureText(text)
        val bw = tw + 8 * density
        val bh = 15 * density
        badgeRect.set(r.right - 4 * density - bw, r.top + 4 * density, r.right - 4 * density, r.top + 4 * density + bh)
        canvas.drawRoundRect(badgeRect, 5 * density, 5 * density, badgeBg)
        canvas.drawText(text, badgeRect.left + 4 * density, badgeRect.bottom - 4 * density, badgePaint)
      }
      if (mode == 4) {
        textPaint.textAlign = Paint.Align.CENTER
        canvas.drawText("NEXT", r.centerX(), r.centerY() + 5 * density, textPaint)
        textPaint.textAlign = Paint.Align.LEFT
      }
      if (label.isNotEmpty()) {
        val text = if (label.length > 10) label.take(9) + "…" else label
        canvas.drawText(text, r.left + 8 * density, r.bottom - 10 * density, textPaint)
      }
    }
  }

  private fun hitTest(x: Float, y: Float): Int {
    for (pad in 0 until DawNative.NUM_PADS) if (rects[pad].contains(x, y)) return pad
    return -1
  }

  /** A pad light at low brightness (its color mixed ~35% over the theme's pad base). */
  private fun dim(c: Int): Int {
    fun mix(v: Int, base: Int) = (base + (v - base) * 0.35f).toInt()
    return Color.rgb(mix(Color.red(c), Color.red(colDimBase)), mix(Color.green(c), Color.green(colDimBase)), mix(Color.blue(c), Color.blue(colDimBase)))
  }

  private val NOTE_NAMES = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")

  private fun isLight(c: Int) = (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) / 255 > 0.62

  // Theme colours (from JS: empty, loaded, NEXT, dim base, outline); dark by default.
  private var colEmpty = Color.rgb(32, 32, 36)
  private var colLoaded = Color.rgb(58, 58, 64)
  private var colNext = Color.rgb(43, 43, 49)
  private var colDimBase = Color.rgb(32, 32, 36)
  private var colOutline = Color.WHITE
  var palette: List<String> = emptyList()
    set(value) {
      if (value == field) return
      field = value
      fun c(i: Int, d: Int) = value.getOrNull(i)?.let { runCatching { Color.parseColor(it) }.getOrNull() } ?: d
      colEmpty = c(0, Color.rgb(32, 32, 36))
      colLoaded = c(1, Color.rgb(58, 58, 64))
      colNext = c(2, Color.rgb(43, 43, 49))
      colDimBase = c(3, Color.rgb(32, 32, 36))
      colOutline = c(4, Color.WHITE)
      invalidate()
    }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
        val i = event.actionIndex
        val pad = hitTest(event.getX(i), event.getY(i))
        if (pad >= 0) {
          // Audio first, everything else after.
          if (!muted) DawNative.nativeNoteOn(slot, DawNative.PAD_BASE_NOTE + pad, 1.0f)
          pointerPad[event.getPointerId(i)] = pad
          pressedCount[pad]++
          if (haptics) performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
          invalidate()
          onPadDown(mapOf("pad" to pad))
        }
        parent?.requestDisallowInterceptTouchEvent(true)
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
        releasePointer(event.getPointerId(event.actionIndex))
      }
      MotionEvent.ACTION_CANCEL -> {
        pointerPad.keys.toList().forEach { releasePointer(it) }
      }
    }
    return true
  }

  private fun releasePointer(pointerId: Int) {
    val pad = pointerPad.remove(pointerId) ?: return
    pressedCount[pad] = maxOf(0, pressedCount[pad] - 1)
    if (pressedCount[pad] == 0) {
      if (!muted) DawNative.nativeNoteOff(slot, DawNative.PAD_BASE_NOTE + pad)
      onPadUp(mapOf("pad" to pad))
    }
    invalidate()
  }
}
