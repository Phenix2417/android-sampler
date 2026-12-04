package expo.modules.dawengine

import android.app.Activity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window

/**
 * Game controllers (Bluetooth / USB gamepads): button presses become named events (A, B, X, Y,
 * L1, R1, L2, R2, Select, Start, Home, L3, R3, Up, Down, Left, Right) sent to JS, where the user's
 * mapping turns them into actions. The activity's window callback is wrapped to see the events
 * before the app's views do; gamepad buttons are consumed (so B doesn't act as Back).
 */
object GamepadIn {
  /** Set by the module while JS listens. */
  @Volatile var emit: ((String, Boolean) -> Unit)? = null
  private val held = HashSet<String>()

  private fun keyName(code: Int): String? = when (code) {
    KeyEvent.KEYCODE_BUTTON_A -> "A"
    KeyEvent.KEYCODE_BUTTON_B -> "B"
    KeyEvent.KEYCODE_BUTTON_X -> "X"
    KeyEvent.KEYCODE_BUTTON_Y -> "Y"
    KeyEvent.KEYCODE_BUTTON_L1 -> "L1"
    KeyEvent.KEYCODE_BUTTON_R1 -> "R1"
    KeyEvent.KEYCODE_BUTTON_L2 -> "L2"
    KeyEvent.KEYCODE_BUTTON_R2 -> "R2"
    KeyEvent.KEYCODE_BUTTON_SELECT, KeyEvent.KEYCODE_BACK -> "Select"
    KeyEvent.KEYCODE_BUTTON_START, KeyEvent.KEYCODE_MENU -> "Start"
    KeyEvent.KEYCODE_BUTTON_MODE -> "Home"
    KeyEvent.KEYCODE_BUTTON_THUMBL -> "L3"
    KeyEvent.KEYCODE_BUTTON_THUMBR -> "R3"
    KeyEvent.KEYCODE_DPAD_UP -> "Up"
    KeyEvent.KEYCODE_DPAD_DOWN -> "Down"
    KeyEvent.KEYCODE_DPAD_LEFT -> "Left"
    KeyEvent.KEYCODE_DPAD_RIGHT -> "Right"
    else -> null
  }

  private fun isPad(dev: InputDevice?): Boolean {
    if (dev == null || dev.isVirtual) return false
    val s = dev.sources
    return (s and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
      (s and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
  }

  private fun set(name: String, down: Boolean) {
    val f = emit ?: return
    val changed = synchronized(held) { if (down) held.add(name) else held.remove(name) }
    if (changed) f(name, down)
  }

  /** true = consumed. Only events from a gamepad, and only while JS listens. */
  fun key(e: KeyEvent): Boolean {
    if (emit == null || !isPad(e.device)) return false
    // Unknown buttons (extra keys on some pads) can still be assigned, by their key code.
    val n = keyName(e.keyCode) ?: if (KeyEvent.isGamepadButton(e.keyCode)) "Btn ${e.keyCode}" else return false
    when (e.action) {
      KeyEvent.ACTION_DOWN -> if (e.repeatCount == 0) set(n, true)
      KeyEvent.ACTION_UP -> set(n, false)
    }
    return true
  }

  /** D-pads that report as a hat axis, and analog triggers, become buttons too. */
  fun motion(e: MotionEvent): Boolean {
    if (emit == null || !isPad(e.device) || e.action != MotionEvent.ACTION_MOVE) return false
    if ((e.source and InputDevice.SOURCE_JOYSTICK) != InputDevice.SOURCE_JOYSTICK) return false
    // D-pad as a hat axis.
    val hx = e.getAxisValue(MotionEvent.AXIS_HAT_X)
    val hy = e.getAxisValue(MotionEvent.AXIS_HAT_Y)
    set("Left", hx < -0.5f); set("Right", hx > 0.5f)
    set("Up", hy < -0.5f); set("Down", hy > 0.5f)
    // Left stick pushed most of the way.
    val sx = e.getAxisValue(MotionEvent.AXIS_X)
    val sy = e.getAxisValue(MotionEvent.AXIS_Y)
    set("LS Left", sx < -0.7f); set("LS Right", sx > 0.7f)
    set("LS Up", sy < -0.7f); set("LS Down", sy > 0.7f)
    // Right stick (Z / RZ on Android's standard gamepad layout).
    val rx = e.getAxisValue(MotionEvent.AXIS_Z)
    val ry = e.getAxisValue(MotionEvent.AXIS_RZ)
    set("RS Left", rx < -0.7f); set("RS Right", rx > 0.7f)
    set("RS Up", ry < -0.7f); set("RS Down", ry > 0.7f)
    val l = maxOf(e.getAxisValue(MotionEvent.AXIS_LTRIGGER), e.getAxisValue(MotionEvent.AXIS_BRAKE))
    val r = maxOf(e.getAxisValue(MotionEvent.AXIS_RTRIGGER), e.getAxisValue(MotionEvent.AXIS_GAS))
    // Only when the pad has analog triggers (else the L2/R2 keys say it).
    if (e.device?.getMotionRange(MotionEvent.AXIS_LTRIGGER) != null || e.device?.getMotionRange(MotionEvent.AXIS_BRAKE) != null) set("L2", l > 0.5f)
    if (e.device?.getMotionRange(MotionEvent.AXIS_RTRIGGER) != null || e.device?.getMotionRange(MotionEvent.AXIS_GAS) != null) set("R2", r > 0.5f)
    return true
  }

  fun list(): List<String> {
    val out = ArrayList<String>()
    for (id in InputDevice.getDeviceIds()) {
      val d: InputDevice? = InputDevice.getDevice(id)
      if (d != null && isPad(d) && !out.contains(d.name)) out.add(d.name)
    }
    return out
  }

  /** Wraps the activity's window callback once. */
  fun hook(activity: Activity?) {
    val w = activity?.window ?: return
    val cb = w.callback ?: return
    if (cb is Hook) return
    w.callback = Hook(cb)
  }

  private class Hook(private val base: Window.Callback) : Window.Callback by base {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = key(event) || base.dispatchKeyEvent(event)
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean = motion(event) || base.dispatchGenericMotionEvent(event)
  }
}
