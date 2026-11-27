package expo.modules.dawengine

import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiInputPort
import android.media.midi.MidiManager
import android.os.Handler
import android.os.Looper
import android.os.Process
import java.util.concurrent.ConcurrentHashMap

/**
 * MIDI out tracks: the engine queues their notes (MidiOutInstrument); a thread here drains the
 * queue and sends each message to the track's chosen device / port / channel — another app's
 * virtual MIDI synth (e.g. AMB-R, if it offers one) or a USB / Bluetooth MIDI device.
 */
object MidiOut {
  private data class Target(val device: String, val port: Int, val channel: Int)

  private val targets = ConcurrentHashMap<Int, Target>()  // by slot
  private val ports = ConcurrentHashMap<String, MidiInputPort>()  // "device#port"
  private val devices = ConcurrentHashMap<String, MidiDevice>()
  private val opening = ConcurrentHashMap.newKeySet<String>()
  @Volatile private var thread: Thread? = null

  private fun manager(ctx: Context): MidiManager? = manager0(ctx.also { ownPackage = it.packageName })
  private fun manager0(ctx: Context): MidiManager? =
    if (ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_MIDI)) ctx.getSystemService(Context.MIDI_SERVICE) as? MidiManager else null

  private fun nameOf(info: MidiDeviceInfo): String {
    val p = info.properties
    return p.getString(MidiDeviceInfo.PROPERTY_NAME)
      ?: listOfNotNull(p.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER), p.getString(MidiDeviceInfo.PROPERTY_PRODUCT)).joinToString(" ").ifEmpty { "MIDI device ${info.id}" }
  }

  private val icons = ConcurrentHashMap<String, String>()  // package -> data URI

  /** The app behind a virtual MIDI device: its launcher icon as a PNG data URI (null for hardware). */
  @Suppress("DEPRECATION")
  private fun iconOf(ctx: Context, info: MidiDeviceInfo): String? {
    if (info.type != MidiDeviceInfo.TYPE_VIRTUAL) return null
    // "service_info" = MidiDeviceInfo.PROPERTY_SERVICE_INFO (a hidden API constant)
    val svc = info.properties.getParcelable<ServiceInfo>("service_info") ?: return null
    val pkg = svc.packageName ?: return null
    icons[pkg]?.let { return it }
    return try {
      val d = ctx.packageManager.getApplicationIcon(pkg)
      val size = 96
      val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      d.setBounds(0, 0, size, size)
      d.draw(Canvas(bmp))
      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
      ("data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)).also { icons[pkg] = it }
    } catch (_: Exception) {
      null
    }
  }

  @Suppress("DEPRECATION")
  private fun all(m: MidiManager): List<MidiDeviceInfo> =
    if (android.os.Build.VERSION.SDK_INT >= 33) m.getDevicesForTransport(MidiManager.TRANSPORT_MIDI_BYTE_STREAM).toList() else m.devices.toList()
  private var ownPackage: String? = null
  /** Devices that take MIDI in, except the DAW's own input. */
  @Suppress("DEPRECATION")
  private fun infos(m: MidiManager): List<MidiDeviceInfo> = all(m).filter {
    it.inputPortCount > 0 && it.properties.getParcelable<ServiceInfo>("service_info")?.packageName.let { p -> p == null || p != ownPackage }
  }

  /** For the MIDI page when the list is empty: is MIDI supported, and what Android sees at all. */
  fun status(ctx: Context): Map<String, Any> {
    val m = manager(ctx) ?: return mapOf("supported" to false, "all" to emptyList<String>())
    return mapOf("supported" to true, "all" to all(m).map { "${nameOf(it)} (in ${it.inputPortCount}, out ${it.outputPortCount})" })
  }

  /** Devices that take MIDI in: name, its input port names, and the kind (virtual = an app, usb, bluetooth). */
  fun list(ctx: Context): List<Map<String, Any>> {
    val m = manager(ctx) ?: return emptyList()
    return infos(m).map { info ->
      val inPorts = info.ports.filter { it.type == android.media.midi.MidiDeviceInfo.PortInfo.TYPE_INPUT }.sortedBy { it.portNumber }
      listOfNotNull(
        "name" to nameOf(info),
        iconOf(ctx, info)?.let { "icon" to it },
        "ports" to inPorts.map { it.name.ifEmpty { "Port ${it.portNumber + 1}" } },
        "kind" to when (info.type) {
          MidiDeviceInfo.TYPE_VIRTUAL -> "virtual"
          MidiDeviceInfo.TYPE_USB -> "usb"
          MidiDeviceInfo.TYPE_BLUETOOTH -> "bluetooth"
          else -> "other"
        },
      ).toMap()
    }
  }

  /** Where slot's notes go; device null = nowhere. */
  fun setTarget(ctx: Context, slot: Int, device: String?, port: Int, channel: Int) {
    if (device == null) {
      targets.remove(slot)
      return
    }
    targets[slot] = Target(device, port, channel.coerceIn(0, 15))
    open(ctx, device, port)
    startThread()
  }

  private fun open(ctx: Context, device: String, port: Int) {
    val key = "$device#$port"
    if (ports.containsKey(key) || !opening.add(key)) return
    val m = manager(ctx) ?: run { opening.remove(key); return }
    val info = infos(m).firstOrNull { nameOf(it) == device } ?: run { opening.remove(key); return }
    val ready: (MidiDevice) -> Unit = { dev ->
      devices[device] = dev
      dev.openInputPort(port)?.let { ports[key] = it }
      opening.remove(key)
    }
    val have = devices[device]
    if (have != null) ready(have)
    else m.openDevice(info, { dev -> if (dev != null) ready(dev) else opening.remove(key) }, Handler(Looper.getMainLooper()))
  }

  private fun startThread() {
    if (thread != null) return
    synchronized(this) {
      if (thread != null) return
      thread = Thread({
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val buf = IntArray(4 * 256)
        val msg = ByteArray(3)
        while (true) {
          val n = DawNative.nativeDrainMidi(buf)
          for (i in 0 until n) {
            val t = targets[buf[i * 4]] ?: continue
            val p = ports["${t.device}#${t.port}"] ?: continue
            msg[0] = (buf[i * 4 + 1] or t.channel).toByte()
            msg[1] = buf[i * 4 + 2].toByte()
            msg[2] = buf[i * 4 + 3].toByte()
            try {
              p.send(msg, 0, 3)
            } catch (_: Exception) {
              ports.remove("${t.device}#${t.port}")
            }
          }
          if (n == 0) Thread.sleep(1)
        }
      }, "midi-out").apply { isDaemon = true; start() }
    }
  }
}
