package expo.modules.dawengine

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher

/**
 * Multi-touch piano keyboard, drawn and touch-handled natively like the pad grid: a key press
 * goes straight to the engine through JNI without touching JavaScript. Sliding a finger glides
 * between keys. Velocity comes from how far down the key you touch (lower = louder).
 */
@SuppressLint("ViewConstructor")
class KeyboardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    /** The keyboard on screen for each slot: MIDI controllers play through it (Scale, Chord, Arp). */
    private val bySlot = java.util.concurrent.ConcurrentHashMap<Int, KeyboardView>()
    fun forSlot(slot: Int): KeyboardView? = bySlot[slot]
    private const val MIDI_POINTER = 100000
  }

  var slot: Int = 0
    set(value) {
      if (field == value) return
      if (isAttachedToWindow) bySlot.remove(field, this)
      releaseAll()
      field = value
      if (isAttachedToWindow) bySlot[value] = this
    }

  /** A controller's key: played like a finger on this key (main thread). */
  fun midiDown(note: Int, velocity: Float) {
    release(MIDI_POINTER + note)
    press(MIDI_POINTER + note, note, velocity)
    invalidate()
  }
  fun midiUp(note: Int) {
    release(MIDI_POINTER + note)
    invalidate()
  }
  var baseNote: Int = 48  // lowest C shown
    set(value) {
      if (field != value) {
        releaseAll()
        field = value
        invalidate()
      }
    }
  /** Notes held from outside (a progression pad): played like a key (strum, arpeggiator) and lit. */
  var hold: IntArray = IntArray(0)
    set(value) {
      if (field.contentEquals(value)) return
      field = value
      release(EXT)
      if (value.isNotEmpty()) press(EXT, value[0], 0.85f, value)
      invalidate()
    }
  private val EXT = -1

  /** The notes the fingers hold now (after Scale / Chord), sent to JS each time they change. */
  private val onNotes by EventDispatcher()
  private val fingerNotes = HashMap<Int, IntArray>()
  private fun reportNotes() {
    val notes = fingerNotes.values.flatMap { it.toList() }.distinct().sorted()
    onNotes(mapOf("notes" to notes))
  }

  /** Notes lit from outside (e.g. a progression pad being played). */
  var lit: IntArray = IntArray(0)
    set(value) {
      if (field.contentEquals(value)) return
      field = value
      invalidate()
    }
  /** A label per pitch class (C … B; "" = none), drawn on every key of that note. */
  var marks: List<String> = emptyList()
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }
  private val markPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.rgb(255, 92, 51)
    textAlign = Paint.Align.CENTER
    isFakeBoldText = true
  }
  private fun mark(note: Int): String = if (marks.size == 12) marks[((note % 12) + 12) % 12] else ""

  /** Rows of keys (portrait: 2), each `octaves` wide, the higher ones on top. */
  var rows: Int = 1
    set(value) {
      val v = value.coerceIn(1, 3)
      if (field == v) return
      releaseAll()
      field = v
      invalidate()
    }
  var octaves: Int = 2
    set(value) {
      field = value.coerceIn(1, 4)
      requestLayout()
      invalidate()
    }

  /** Scale: 12 entries (C … B), 1 = in the scale; empty = off. Keys outside are dimmed and silent. */
  var scale: IntArray = IntArray(0)
    set(value) {
      if (field.contentEquals(value)) return
      releaseAll()
      field = value
      invalidate()
    }
  /** Chord: semitone intervals played from the key; empty = single notes. */
  var chord: IntArray = IntArray(0)
    set(value) {
      if (field.contentEquals(value)) return
      releaseAll()
      field = value
    }
  /** With a scale: notes stacked in thirds of the scale (3 = triad, 4 = 7th); 0 = off. */
  var chordSteps: Int = 0
    set(value) {
      if (field == value) return
      releaseAll()
      field = value
    }

  /** Strum: ms between a chord's notes (low to high); 0 = all at once. */
  var strum: Int = 0

  /** Arpeggiator: 0 off, 1 up, 2 down, 3 up-down, 4 random, 5 as played. */
  var arp: Int = 0
    set(value) {
      if (field == value) return
      releaseAll()
      arpStop()
      field = value
    }
  /** Arpeggiator step in ms (from the tempo and the rate) and range in octaves. */
  var arpStep: Int = 125
  var arpOctaves: Int = 1
  /** Custom pattern (mode 6): per step the held note to play (0 = lowest), -1 = rest. */
  var arpPattern: IntArray = IntArray(0)

  private data class ArpNote(val note: Int, val vel: Float, val order: Int)
  private val arpHeld = ArrayList<ArpNote>()
  private val pointerArp = HashSet<Int>()
  private var arpCounter = 0
  private var arpIndex = 0
  private var arpSounding = -1
  private var arpRunning = false
  private val arpGate = Runnable { arpRelease() }
  private val arpTick: Runnable = object : Runnable {
    override fun run() {
      arpRelease()
      val seq = arpSequence()
      if (seq.isEmpty()) {
        arpRunning = false
        return
      }
      val pick: ArpNote? = if (arp == 6 && arpPattern.isNotEmpty()) {
        val v = arpPattern[arpIndex % arpPattern.size]
        if (v < 0) null else seq[v % seq.size]
      } else if (arp == 4) seq[(Math.random() * seq.size).toInt().coerceIn(0, seq.size - 1)] else seq[arpIndex % seq.size]
      arpIndex++
      if (pick == null) {
        // Rest: nothing sounds this step.
        handler.postDelayed(this, maxOf(20L, arpStep.toLong()))
        return
      }
      DawNative.nativeNoteOn(slot, pick.note, pick.vel)
      arpSounding = pick.note
      invalidate()
      handler.removeCallbacks(arpGate)
      handler.postDelayed(arpGate, maxOf(20L, (arpStep * 0.8).toLong()))
      handler.postDelayed(this, maxOf(20L, arpStep.toLong()))
    }
  }

  private fun arpRelease() {
    if (arpSounding >= 0) {
      DawNative.nativeNoteOff(slot, arpSounding)
      invalidate()
    }
    arpSounding = -1
  }

  /** The key that lights for a note: itself if shown, else the same-name key in the top row. */
  private fun shownKey(n: Int): Int {
    val max = baseNote + rows * octaves * 12
    if (n in baseNote..max) return n
    val topBase = baseNote + (rows - 1) * octaves * 12
    return topBase + (((n - topBase) % 12) + 12) % 12
  }

  /** The arpeggiator's note sounding now is lit brightly; held keys are lit pale while it runs. */
  private fun keyColor(note: Int, base: Int): Int {
    if (arpSounding >= 0 && shownKey(arpSounding) == note) return Color.rgb(255, 92, 51)
    for (n in lit) if (shownKey(n) == note) return Color.rgb(255, 92, 51)
    for (n in 0..127) {
      if (ExtNotes.isLit(slot, n) && shownKey(n) == note) return Color.rgb(255, 92, 51)  // a MIDI controller's key, or playback
      if (held[n] > 0 && shownKey(n) == note) return if (arp != 0) Color.rgb(255, 177, 153) else Color.rgb(255, 92, 51)
    }
    return base
  }

  private fun arpStop() {
    handler.removeCallbacks(arpTick)
    handler.removeCallbacks(arpGate)
    arpRunning = false
    arpRelease()
    arpHeld.clear()
  }

  private fun arpSequence(): List<ArpNote> {
    val base = if (arp == 5) arpHeld.sortedBy { it.order } else arpHeld.sortedBy { it.note }
    val unique = base.distinctBy { it.note }
    val up = ArrayList<ArpNote>()
    for (o in 0 until arpOctaves.coerceIn(1, 4)) for (h in unique) if (h.note + o * 12 < 128) up.add(ArpNote(h.note + o * 12, h.vel, h.order))
    return when (arp) {
      2 -> up.reversed()
      3 -> if (up.size > 2) up + up.subList(1, up.size - 1).reversed() else up
      else -> up
    }
  }

  private val pointerKey = HashMap<Int, Int>()
  /** Notes actually sounding for each finger (a strum adds them one by one). */
  private val pointerPlayed = HashMap<Int, ArrayList<Int>>()
  private val pointerTimers = HashMap<Int, ArrayList<Runnable>>()
  private val handler = Handler(Looper.getMainLooper())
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

  private val semiToStep = intArrayOf(0, 1, 1, 2, 2, 3, 4, 4, 4, 5, 6, 6)

  private fun scaleOn() = scale.size == 12 && scale.any { it != 0 }
  private fun inScale(note: Int) = !scaleOn() || scale[((note % 12) + 12) % 12] != 0

  /** The notes one key plays (scale / chord); empty when the key is outside the scale. */
  private fun keyNotes(note: Int): IntArray {
    if (!inScale(note)) return IntArray(0)
    if (scaleOn() && chordSteps > 1) {
      val out = ArrayList<Int>()
      var k = 0
      var p = note
      while (p < 128 && out.size < chordSteps) {
        if (scale[p % 12] != 0) {
          if (k % 2 == 0) out.add(p)
          k++
        }
        p++
      }
      return out.toIntArray()
    }
    if (chord.isNotEmpty()) {
      if (!scaleOn()) return chord.map { note + it }.filter { it in 0..127 }.toIntArray()
      // Scale-aware chords: each chord interval becomes a scale step (3rd → 2 steps, 5th → 4 …).
      val inKey = ArrayList<Int>()
      var p = note
      while (p < 128 && inKey.size < 24) {
        if (scale[p % 12] != 0) inKey.add(p)
        p++
      }
      return chord.map { semiToStep[((it % 12) + 12) % 12] + (it / 12) * 7 }
        .mapNotNull { inKey.getOrNull(it) }
        .distinct()
        .toIntArray()
    }
    return intArrayOf(note)
  }

  private val rowGap get() = 4f * density
  private fun rowHeight() = (height - rowGap * (rows - 1)) / rows

  // MIDI controllers light the keys they play.
  private val extListener: () -> Unit = { invalidate() }
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    bySlot[slot] = this
    ExtNotes.listen(extListener)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val ww = whiteWidth()
    val h = rowHeight()
    val gap = 1.5f * density
    val r = 4f * density
    // Rows: the lowest at the bottom.
    for (fromTop in 0 until rows) {
      val off = (rows - 1 - fromTop) * octaves * 12
      val top = fromTop * (h + rowGap)
      for (i in 0 until whiteCount) {
        val note = whiteNote(i) + off
        val base = if (inScale(note)) Color.rgb(232, 232, 236) else Color.rgb(142, 142, 150)
        white.color = keyColor(note, base)
        // The closing C of a lower row is the first key of the row above: that copy lights dimmed.
        if (fromTop > 0 && i == whiteCount - 1 && white.color != base) white.color = Color.rgb(255, 177, 153)
        rect.set(i * ww + gap / 2, top, (i + 1) * ww - gap / 2, top + h)
        canvas.drawRoundRect(rect, r, r, white)
        if ((note - baseNote) % 12 == 0) canvas.drawText("C${note / 12 - 1}", i * ww + ww / 2, top + h - 8 * density, label)
        val m = mark(note)
        if (m.isNotEmpty()) {
          // Chord names: one line (shrunk to fit the key), same height on every key, grey.
          markPaint.textSize = 12f * density
          val tw = markPaint.measureText(m)
          if (tw > ww - 4 * density) markPaint.textSize *= (ww - 4 * density) / tw
          markPaint.color = Color.rgb(107, 107, 115)
          canvas.drawText(m, i * ww + ww / 2, top + h * 0.78f, markPaint)
        }
      }
      val bw = ww * 0.62f
      val bh = h * 0.6f
      for (i in 0 until whiteCount - 1) {
        if (!blackAfterWhite[i % 7]) continue
        val note = whiteNote(i) + 1 + off
        black.color = keyColor(note, if (inScale(note)) Color.rgb(30, 30, 34) else Color.rgb(85, 85, 92))
        val cx = (i + 1) * ww
        rect.set(cx - bw / 2, top, cx + bw / 2, top + bh)
        canvas.drawRoundRect(rect, r, r, black)
        val m = mark(note)
        if (m.isNotEmpty()) {
          markPaint.textSize = 11f * density
          val bt = markPaint.measureText(m)
          if (bt > bw - 2 * density) markPaint.textSize *= (bw - 2 * density) / bt  // one line, fits the key
          markPaint.color = Color.rgb(200, 200, 208)
          canvas.drawText(m, cx, top + bh - 8 * density, markPaint)
        }
      }
    }
  }

  /** The row under y (0 = top) and y within it. */
  private fun rowAt(y: Float): Pair<Int, Float> {
    val h = rowHeight()
    val fromTop = (y / (h + rowGap)).toInt().coerceIn(0, rows - 1)
    return Pair(fromTop, (y - fromTop * (h + rowGap)).coerceIn(0f, h))
  }

  private fun noteAt(x: Float, y0: Float): Int {
    val ww = whiteWidth()
    if (ww <= 0) return -1
    val (fromTop, y) = rowAt(y0)
    val off = (rows - 1 - fromTop) * octaves * 12
    val bw = ww * 0.62f
    if (y < rowHeight() * 0.6f) {
      for (i in 0 until whiteCount - 1) {
        if (!blackAfterWhite[i % 7]) continue
        val cx = (i + 1) * ww
        if (x >= cx - bw / 2 && x <= cx + bw / 2) return whiteNote(i) + 1 + off
      }
    }
    val i = (x / ww).toInt().coerceIn(0, whiteCount - 1)
    return whiteNote(i) + off
  }

  // Velocity: lower on the key = louder (within its row).
  private fun velocityAt(y: Float) = (0.45f + 0.55f * (rowAt(y).second / rowHeight().coerceAtLeast(1f))).coerceIn(0.1f, 1f)

  /** given: notes from outside (a progression pad) instead of the key's own notes. */
  private fun press(pointerId: Int, key: Int, velocity: Float, given: IntArray? = null) {
    if (key !in 0..127) return
    val notes = given ?: keyNotes(key)
    if (pointerId != EXT) {
      fingerNotes[pointerId] = notes
      reportNotes()
    }
    if (arp != 0) {
      // Arpeggiator: the key's notes join the pattern instead of sounding together.
      pointerKey[pointerId] = key
      pointerArp.add(pointerId)
      pointerPlayed[pointerId] = ArrayList(notes.toList())
      for (n in notes) {
        arpHeld.add(ArpNote(n, velocity, arpCounter++))
        held[n]++
      }
      if (!arpRunning && arpHeld.isNotEmpty()) {
        arpRunning = true
        arpIndex = 0
        arpTick.run()
      }
      return
    }
    val played = ArrayList<Int>()
    val timers = ArrayList<Runnable>()
    pointerKey[pointerId] = key
    pointerPlayed[pointerId] = played
    pointerTimers[pointerId] = timers
    notes.forEachIndexed { i, n ->
      val play = Runnable {
        DawNative.nativeNoteOn(slot, n, velocity)
        held[n]++
        played.add(n)
        invalidate()
      }
      if (i == 0 || strum <= 0) play.run()
      else {
        timers.add(play)
        handler.postDelayed(play, (i * strum).toLong())
      }
    }
  }

  private fun release(pointerId: Int) {
    if (pointerId != EXT && fingerNotes.remove(pointerId) != null) reportNotes()
    pointerKey.remove(pointerId)
    pointerTimers.remove(pointerId)?.forEach { handler.removeCallbacks(it) }
    if (pointerArp.remove(pointerId)) {
      val notes = pointerPlayed.remove(pointerId) ?: return
      for (n in notes) {
        held[n] = maxOf(0, held[n] - 1)
        val i = arpHeld.indexOfFirst { it.note == n }
        if (i >= 0) arpHeld.removeAt(i)
      }
      if (arpHeld.isEmpty()) arpStop()
      return
    }
    val played = pointerPlayed.remove(pointerId) ?: return
    for (n in played) {
      held[n] = maxOf(0, held[n] - 1)
      if (held[n] == 0) DawNative.nativeNoteOff(slot, n)
    }
  }

  private fun releaseAll() {
    pointerKey.keys.toList().forEach { release(it) }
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
          val current = pointerKey[id] ?: continue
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
    bySlot.remove(slot, this)
    ExtNotes.unlisten(extListener)
    releaseAll()
    arpStop()
    super.onDetachedFromWindow()
  }
}
