package expo.modules.dawengine

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Notes held from outside the screen (MIDI controllers, other apps), per slot, so the pads and
 * keys light up for them like on MPC hardware. Views listen and redraw on the main thread.
 */
object ExtNotes {
  private val held = Array(16) { IntArray(128) }
  private val listeners = CopyOnWriteArrayList<() -> Unit>()
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var posted = false
  private val fire = Runnable {
    posted = false
    listeners.forEach { it() }
  }

  fun isOn(slot: Int, note: Int): Boolean = slot in 0..15 && note in 0..127 && held[slot][note] > 0

  fun on(slot: Int, note: Int) {
    if (slot !in 0..15 || note !in 0..127) return
    held[slot][note]++
    changed()
  }

  fun off(slot: Int, note: Int) {
    if (slot !in 0..15 || note !in 0..127 || held[slot][note] == 0) return
    held[slot][note]--
    changed()
  }

  fun clear() {
    held.forEach { it.fill(0) }
    changed()
  }

  private fun changed() {
    if (posted) return
    posted = true
    main.post(fire)
  }

  // ---- playback: the sequencer's notes, polled ~30 fps while anything listens ----
  private val seq = Array(16) { LongArray(2) }
  private val poll = object : Runnable {
    override fun run() {
      var changed = false
      for (s in 0 until 16) {
        val v = DawNative.nativeGetSequencedNotes(s)
        if (v[0] != seq[s][0] || v[1] != seq[s][1]) {
          seq[s][0] = v[0]
          seq[s][1] = v[1]
          changed = true
        }
      }
      if (changed) listeners.forEach { it() }
      if (listeners.isNotEmpty()) main.postDelayed(this, 33)
    }
  }

  /** A note played by the sequencer now. */
  fun isPlaying(slot: Int, note: Int): Boolean {
    if (slot !in 0..15 || note !in 0..127) return false
    val w = seq[slot][note / 64]
    return (w ushr (note % 64)) and 1L == 1L
  }

  /** Held from a controller, or played by the sequencer. */
  fun isLit(slot: Int, note: Int) = isOn(slot, note) || isPlaying(slot, note)

  fun listen(l: () -> Unit) {
    val first = listeners.isEmpty()
    listeners.add(l)
    if (first) main.post(poll)
  }
  fun unlisten(l: () -> Unit) { listeners.remove(l) }
}
