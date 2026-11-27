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

  fun listen(l: () -> Unit) { listeners.add(l) }
  fun unlisten(l: () -> Unit) { listeners.remove(l) }
}
