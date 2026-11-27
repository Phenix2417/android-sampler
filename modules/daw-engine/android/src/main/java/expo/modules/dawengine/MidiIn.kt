package expo.modules.dawengine

import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.util.concurrent.ConcurrentHashMap

/**
 * MIDI controllers in: USB keyboards are opened as soon as they're plugged in; Bluetooth LE ones
 * after a search + connect. Their notes go straight to the engine (DawNative.nativeNoteOn) on the
 * target slot (the selected track), so they sound, and record, like the on-screen keys.
 */
object MidiIn {
  @Volatile private var targetSlot = -1

  private class Opened(val device: MidiDevice, val ports: List<MidiOutputPort>, val kind: String)

  private val opened = ConcurrentHashMap<String, Opened>()  // by name
  private val openingIds = ConcurrentHashMap.newKeySet<Int>()
  private val off = ConcurrentHashMap.newKeySet<String>()
  private val heldSlot = IntArray(128) { -1 }  // note -> slot it started on (so note-offs follow it)
  private val heldKeys = arrayOfNulls<KeyboardView>(128)  // note -> the keyboard it went through
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var started = false
  private val midiServiceUuid = ParcelUuid.fromString("03B80E5A-EDE8-4B33-A751-6CE34EC4C700")

  private fun manager(ctx: Context): MidiManager? =
    if (ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_MIDI)) ctx.getSystemService(Context.MIDI_SERVICE) as? MidiManager else null

  private fun nameOf(info: MidiDeviceInfo): String {
    val p = info.properties
    return p.getString(MidiDeviceInfo.PROPERTY_NAME)
      ?: listOfNotNull(p.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER), p.getString(MidiDeviceInfo.PROPERTY_PRODUCT)).joinToString(" ").ifEmpty { "MIDI device ${info.id}" }
  }

  private val callback = object : MidiManager.DeviceCallback() {
    override fun onDeviceAdded(device: MidiDeviceInfo) { appContext?.let { open(it, device) } }
    override fun onDeviceRemoved(device: MidiDeviceInfo) { close(nameOf(device)) }
  }
  private var appContext: Context? = null

  /** Starts watching for controllers (once). */
  @Suppress("DEPRECATION")
  fun start(ctx: Context) {
    if (started) return
    val m = manager(ctx) ?: return
    started = true
    appContext = ctx.applicationContext
    m.registerDeviceCallback(callback, main)
    m.devices.forEach { open(ctx, it) }
  }

  private fun kindOf(info: MidiDeviceInfo) = when (info.type) {
    MidiDeviceInfo.TYPE_USB -> "usb"
    MidiDeviceInfo.TYPE_BLUETOOTH -> "bluetooth"
    else -> "other"
  }

  /** USB and Bluetooth devices that send MIDI (other apps' virtual ports are left alone). */
  private fun open(ctx: Context, info: MidiDeviceInfo) {
    if (info.outputPortCount == 0 || info.type == MidiDeviceInfo.TYPE_VIRTUAL) return
    val name = nameOf(info)
    if (opened.containsKey(name) || !openingIds.add(info.id)) return
    val m = manager(ctx) ?: return
    m.openDevice(info, { dev -> openingIds.remove(info.id); if (dev != null) attach(dev, kindOf(info)) }, main)
  }

  private fun attach(dev: MidiDevice, kind: String) {
    val name = nameOf(dev.info)
    val ports = (0 until dev.info.outputPortCount).mapNotNull { i -> dev.openOutputPort(i)?.also { it.connect(Parser(name)) } }
    opened.put(name, Opened(dev, ports, kind))?.let { old -> closeQuietly(old) }
  }

  private fun closeQuietly(o: Opened) {
    o.ports.forEach { runCatching { it.close() } }
    runCatching { o.device.close() }
  }

  private fun close(name: String) {
    opened.remove(name)?.let { closeQuietly(it) }
    releaseAll()
  }

  private fun noteOff(note: Int) {
    val slot = heldSlot[note]
    heldSlot[note] = -1
    val kb = heldKeys[note]
    heldKeys[note] = null
    if (kb != null) main.post { kb.midiUp(note) }
    else if (slot >= 0) {
      DawNative.nativeNoteOff(slot, note)
      ExtNotes.off(slot, note)
    }
  }

  private fun releaseAll() {
    for (n in 0 until 128) noteOff(n)
    ExtNotes.clear()
  }

  /** Other apps sending to the DAW's own MIDI input (DawMidiService). */
  const val APPS = "Other apps"
  val appReceiver: MidiReceiver = Parser(APPS)

  fun list(ctx: Context): List<Map<String, Any>> {
    start(ctx)
    return opened.entries.sortedBy { it.key }.map { (name, o) -> mapOf("name" to name, "kind" to o.kind, "enabled" to !off.contains(name)) } +
      mapOf("name" to APPS, "kind" to "virtual", "enabled" to !off.contains(APPS))
  }

  fun setEnabled(name: String, on: Boolean) {
    if (on) off.remove(name) else { off.add(name); releaseAll() }
  }

  fun setTarget(slot: Int) {
    if (slot != targetSlot) releaseAll()
    targetSlot = slot
  }

  /** Bluetooth LE MIDI devices nearby (scans for a few seconds). Needs the Bluetooth permissions. */
  @SuppressLint("MissingPermission")
  fun scan(ctx: Context, seconds: Long, done: (List<Map<String, String>>?, String?) -> Unit) {
    val adapter = (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
    if (adapter == null || !ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) return done(null, "This phone has no Bluetooth LE")
    if (!adapter.isEnabled) return done(null, "Turn Bluetooth on, then search again")
    val scanner = adapter.bluetoothLeScanner ?: return done(null, "Bluetooth is not ready")
    val found = LinkedHashMap<String, String>()
    val cb = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        val d = result.device
        found[d.address] = d.name ?: result.scanRecord?.deviceName ?: d.address
      }
    }
    val filter = ScanFilter.Builder().setServiceUuid(midiServiceUuid).build()
    val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
    try {
      scanner.startScan(listOf(filter), settings, cb)
    } catch (e: Exception) {
      return done(null, e.message ?: "Could not search")
    }
    main.postDelayed({
      runCatching { scanner.stopScan(cb) }
      // Ones already connected are left out (listed above, in the controllers).
      done(found.filterValues { n -> !opened.containsKey(n) }.map { (a, n) -> mapOf("address" to a, "name" to n) }, null)
    }, seconds * 1000)
  }

  @SuppressLint("MissingPermission")
  fun connect(ctx: Context, address: String, done: (Boolean) -> Unit) {
    start(ctx)
    val m = manager(ctx) ?: return done(false)
    val adapter = (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter ?: return done(false)
    val device = runCatching { adapter.getRemoteDevice(address) }.getOrNull() ?: return done(false)
    m.openBluetoothDevice(device, { dev ->
      if (dev == null) done(false) else { attach(dev, "bluetooth"); done(true) }
    }, main)
  }

  /** MIDI bytes → note on / off (running status; real-time and system bytes skipped). */
  private class Parser(val name: String) : MidiReceiver() {
    private var status = 0
    private var d1 = -1
    override fun onSend(msg: ByteArray, offset: Int, count: Int, timestamp: Long) {
      for (i in offset until offset + count) {
        val b = msg[i].toInt() and 0xFF
        if (b >= 0xF8) continue
        if (b >= 0x80) {
          status = if (b < 0xF0) b else 0
          d1 = -1
          continue
        }
        if (status == 0) continue
        val kind = status and 0xF0
        if (d1 < 0) {
          d1 = b
          if (kind == 0xC0 || kind == 0xD0) d1 = -1  // one data byte: nothing to do
          continue
        }
        handle(kind, d1, b)
        d1 = -1
      }
    }

    private fun handle(kind: Int, note: Int, value: Int) {
      when {
        kind == 0x90 && value > 0 -> {
          val slot = targetSlot
          if (slot < 0 || off.contains(name)) return
          noteOff(note)
          heldSlot[note] = slot
          // A keyboard on screen for the track: through it, so Scale, Chord and Arp apply
          // (as on MPC hardware); otherwise (pads) straight to the engine.
          val kb = KeyboardView.forSlot(slot)
          if (kb != null) {
            heldKeys[note] = kb
            main.post { kb.midiDown(note, value / 127f) }
          } else {
            DawNative.nativeNoteOn(slot, note, value / 127f)
            ExtNotes.on(slot, note)
          }
        }
        kind == 0x80 || kind == 0x90 -> {
          noteOff(note)
        }
        kind == 0xB0 && (note == 120 || note == 123) -> releaseAll()  // all sound / notes off
      }
    }
  }
}
