package expo.modules.dawengine

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.media.AudioManager
import android.net.Uri
import expo.modules.interfaces.permissions.Permissions
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DawEngineModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var userStarted = false
  @Volatile private var capturingPhone = false
  private var pendingCapture: Promise? = null

  companion object {
    private const val CAPTURE_REQUEST = 47110
  }

  override fun definition() = ModuleDefinition {
    Name("DawEngine")

    Events("onGamepad")

    OnCreate {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val rate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
      val burst = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 192
      DawNative.nativeSetDefaultStreamValues(rate, burst)
      // USB MIDI keyboards plugged in now or later play the selected track.
      runCatching { MidiIn.start(context) }
      // Game controllers: button presses go to JS (the controller mapping in Settings).
      GamepadIn.emit = { b, down -> runCatching { sendEvent("onGamepad", mapOf("button" to b, "down" to down)) } }
      appContext.currentActivity?.let { a -> a.runOnUiThread { GamepadIn.hook(a) } }
    }

    OnActivityEntersBackground {
      // Keep running while recording (e.g. capturing YouTube from the background).
      val recording = DawNative.nativeGetTransport()[1] == 1.0
      if (userStarted && !recording) {
        DawNative.nativeStop()
        DawNative.nativeShutdown()
      }
    }
    OnActivityEntersForeground {
      if (userStarted) DawNative.nativeStart()
      appContext.currentActivity?.let { a -> a.runOnUiThread { GamepadIn.hook(a) } }
    }
    OnDestroy {
      GamepadIn.emit = null
      DawNative.nativeShutdown()
      DawNative.nativeCollectGarbage()
    }

    // ---------------- engine ----------------

    AsyncFunction("start") {
      userStarted = true
      if (!DawNative.nativeStart()) throw IllegalStateException("Could not open audio output")
      info()
    }
    Function("getInfo") { info() }

    // ---------------- arrangement ----------------

    Function("setSong") { data: List<Double> ->
      DawNative.nativeSetSong(data.toDoubleArray())
      DawNative.nativeCollectGarbage()
    }
    // MIDI out tracks: the devices / apps that take MIDI in, and where a track's notes go.
    Function("midiDevices") { MidiOut.list(context) }
    // Notes sounding on a slot now (playback + played), for the piano roll's keys.
    Function("soundingNotes") { slot: Int ->
      val v = DawNative.nativeGetSequencedNotes(slot)
      (0 until 128).filter { n -> (v[n / 64] ushr (n % 64)) and 1L == 1L }
    }

    // MIDI controllers in (USB: automatic; Bluetooth LE: search + connect).
    Function("midiInputs") { MidiIn.list(context) }
    Function("gamepads") { GamepadIn.list() }
    Function("setMidiInputEnabled") { name: String, on: Boolean -> MidiIn.setEnabled(name, on) }
    Function("setMidiInputTarget") { slot: Int -> MidiIn.setTarget(slot) }
    AsyncFunction("scanBluetoothMidi") { promise: Promise ->
      val needed = if (Build.VERSION.SDK_INT >= 31) arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
      val run = {
        MidiIn.scan(context, 5) { list, error ->
          if (list == null) promise.reject("ERR_BLUETOOTH", error ?: "Could not search", null) else promise.resolve(list)
        }
      }
      val perms = appContext.permissions
      if (perms == null || perms.hasGrantedPermissions(*needed)) run()
      else perms.askForPermissions({ result ->
        if (needed.all { result[it]?.status == PermissionsStatus.GRANTED }) run()
        else promise.reject("ERR_PERMISSION", "Bluetooth permission is needed to find MIDI devices", null)
      }, *needed)
    }
    AsyncFunction("connectBluetoothMidi") { address: String, promise: Promise ->
      MidiIn.connect(context, address) { ok -> promise.resolve(ok) }
    }
    Function("midiStatus") { MidiOut.status(context) }
    Function("setMidiOut") { slot: Int, device: String?, port: Int, channel: Int -> MidiOut.setTarget(context, slot, device, port, channel) }

    Function("setTrackInstrument") { slot: Int, type: Int ->
      DawNative.nativeSetTrackInstrument(slot, type)
      DawNative.nativeCollectGarbage()
    }
    Function("setSynthParams") { slot: Int, values: List<Double> ->
      DawNative.nativeSetSynthParams(slot, FloatArray(values.size) { values[it].toFloat() })
    }

    // ---------------- sampler plugin ----------------

    AsyncFunction("loadDefaultKit") { slot: Int ->
      DefaultKit.build().mapIndexed { pad, sound ->
        DawNative.nativeSamplerLoadPcm(slot, pad, sound.audio.stereo, sound.audio.sampleRate)
        sound.name
      }
    }
    // SoundFont tracks: the file is kept in the app's files (so it loads again next launch).
    AsyncFunction("loadSoundFont") { slot: Int, uri: String ->
      val src = Uri.parse(uri)
      val dir = java.io.File(context.filesDir, "soundfonts").apply { mkdirs() }
      val name = (src.lastPathSegment ?: "soundfont.sf2").substringAfterLast('/')
      val keep = java.io.File(dir, name)
      val inside = src.scheme == "file" && src.path?.startsWith(dir.absolutePath) == true
      if (!inside) {
        context.contentResolver.openInputStream(src).use { input ->
          requireNotNull(input) { "Cannot open the file" }
          keep.outputStream().use { input.copyTo(it) }
        }
      }
      val file = if (inside) java.io.File(src.path!!) else keep
      val lines = DawNative.nativeLoadSoundFont(slot, file.absolutePath)
      DawNative.nativeCollectGarbage()
      if (lines.size == 1 && lines[0].startsWith("!")) throw IllegalStateException(lines[0].substring(1))
      mapOf(
        "uri" to Uri.fromFile(file).toString(),
        "presets" to lines.map { l ->
          val p = l.split('\t', limit = 3)
          mapOf("bank" to (p.getOrNull(0)?.toIntOrNull() ?: 0), "program" to (p.getOrNull(1)?.toIntOrNull() ?: 0), "name" to (p.getOrNull(2) ?: ""))
        },
      )
    }
    Function("setSoundFontPreset") { slot: Int, index: Int -> DawNative.nativeSetSoundFontPreset(slot, index) }

    AsyncFunction("loadSample") { slot: Int, pad: Int, uri: String ->
      require(pad in 0 until DawNative.NUM_PADS) { "pad must be 0-15" }
      val audio = AudioDecoder.decode(context, Uri.parse(uri))
      if (!DawNative.nativeSamplerLoadPcm(slot, pad, audio.stereo, audio.sampleRate)) {
        throw IllegalStateException("Engine busy, try again")
      }
      mapOf("frames" to audio.frames, "sampleRate" to audio.sampleRate, "durationMs" to audio.frames * 1000.0 / audio.sampleRate)
    }
    Function("clearPad") { slot: Int, pad: Int -> DawNative.nativeSamplerClearPad(slot, pad) }
    Function("copyPad") { slot: Int, src: Int, dst: Int ->
      DawNative.nativeSamplerCopyPad(slot, src, dst)
      DawNative.nativeCollectGarbage()
    }
    Function("setPadParams") { slot: Int, pad: Int, gain: Double, pitch: Double, gate: Boolean, mono: Boolean, start: Double, end: Double ->
      DawNative.nativeSamplerSetPadParams(slot, pad, gain.toFloat(), pitch.toFloat(), gate, mono, start.toLong(), end.toLong())
    }
    Function("setPadTimeLock") { slot: Int, pad: Int, on: Boolean ->
      DawNative.nativeSamplerSetTimeLock(slot, pad, on)
    }
    Function("previewRegion") { slot: Int, pad: Int, start: Double, end: Double ->
      DawNative.nativeSamplerPreview(slot, pad, start.toLong(), end.toLong())
    }
    Function("getSampleInfo") { slot: Int, pad: Int ->
      val v = DawNative.nativeSamplerGetSampleInfo(slot, pad)
      mapOf("frames" to v[0], "sampleRate" to v[1].toInt())
    }
    Function("getPeaks") { slot: Int, pad: Int, start: Double, end: Double, buckets: Int ->
      DawNative.nativeSamplerGetPeaks(slot, pad, start.toLong(), end.toLong(), buckets)
    }

    // ---------------- live playing ----------------
    // On-screen pads and keys call the engine directly from native touch handling; these are
    // for JS-side triggers (piano-roll note preview, etc.).

    Function("noteOn") { slot: Int, pitch: Int, velocity: Double -> DawNative.nativeNoteOn(slot, pitch, velocity.toFloat()) }
    Function("noteOff") { slot: Int, pitch: Int -> DawNative.nativeNoteOff(slot, pitch) }
    // Note-on with per-note pan / fine tune (piano-roll preview). Release with noteOff.
    Function("previewNote") { slot: Int, pitch: Int, velocity: Double, pan: Double, cents: Double ->
      DawNative.nativePreviewNote(slot, pitch, velocity.toFloat(), pan.toFloat(), cents.toFloat())
    }
    Function("allNotesOff") { DawNative.nativeAllNotesOff() }

    // ---------------- transport ----------------

    Function("play") { DawNative.nativePlay() }
    Function("stop") { DawNative.nativeStop() }
    Function("setPosition") { tick: Double -> DawNative.nativeSetPosition(tick) }
    Function("setMetronome") { on: Boolean -> DawNative.nativeSetMetronome(on) }
    Function("getTransport") {
      val t = DawNative.nativeGetTransport()
      mapOf("playing" to (t[0] == 1.0), "recording" to (t[1] == 1.0), "tick" to t[2])
    }

    AsyncFunction("requestMicPermission") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(appContext.permissions, promise, Manifest.permission.RECORD_AUDIO)
    }
    // Asks for the microphone permission and Android's screen-capture consent (needed to capture
    // other apps' audio), then starts the foreground service that holds the capture token.
    AsyncFunction("requestPhoneAudio") { promise: Promise ->
      if (!PlaybackCapture.supported) {
        promise.resolve(mapOf("granted" to false, "reason" to "Recording phone audio needs Android 10 or newer"))
        return@AsyncFunction
      }
      val perms = appContext.permissions
      val launch = {
        val activity = appContext.currentActivity
        if (activity == null) {
          promise.resolve(mapOf("granted" to false, "reason" to "App is not in the foreground"))
        } else {
          pendingCapture = promise
          val mgr = context.getSystemService(MediaProjectionManager::class.java)
          activity.startActivityForResult(mgr.createScreenCaptureIntent(), CAPTURE_REQUEST)
        }
      }
      if (perms == null || perms.hasGrantedPermissions(Manifest.permission.RECORD_AUDIO)) {
        launch()
      } else {
        perms.askForPermissions({ result ->
          if (result[Manifest.permission.RECORD_AUDIO]?.status == PermissionsStatus.GRANTED) launch()
          else promise.resolve(mapOf("granted" to false, "reason" to "Microphone permission is needed to record phone audio"))
        }, Manifest.permission.RECORD_AUDIO)
      }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != CAPTURE_REQUEST) return@OnActivityResult
      val promise = pendingCapture ?: return@OnActivityResult
      pendingCapture = null
      val data = payload.data
      if (payload.resultCode != Activity.RESULT_OK || data == null) {
        promise.resolve(mapOf("granted" to false, "reason" to "Screen capture was cancelled"))
        return@OnActivityResult
      }
      CaptureService.onReady = { ok, reason -> promise.resolve(mapOf("granted" to ok, "reason" to (reason ?: ""))) }
      val intent = Intent(context, CaptureService::class.java)
        .putExtra(CaptureService.EXTRA_RESULT_CODE, payload.resultCode)
        .putExtra(CaptureService.EXTRA_DATA, data)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
    }

    AsyncFunction("startRecording") { source: String ->
      val code = when (source) { "mic" -> 1; "phone" -> 2; else -> 0 }
      if (!DawNative.nativeStartRecording(code)) {
        throw IllegalStateException(if (code == 1) "Could not open the microphone" else "Audio engine not running")
      }
      if (code == 2) {
        val sampleRate = DawNative.nativeGetInfo()[1].toInt().takeIf { it > 0 } ?: 48000
        if (!PlaybackCapture.supported || !PlaybackCapture.start(sampleRate)) {
          DawNative.nativeStopRecording()
          PlaybackCapture.stop(context)
          throw IllegalStateException("Could not start capturing phone audio")
        }
        capturingPhone = true
      }
    }
    AsyncFunction("stopRecording") {
      val r = DawNative.nativeStopRecording()
      if (capturingPhone) {
        capturingPhone = false
        PlaybackCapture.stop(context)
      }
      val notes = DawNative.nativeTakeRecordedNotes()
      DawNative.nativeCollectGarbage()
      mapOf(
        "audio" to if (r[0] >= 0) mapOf("assetId" to r[0].toInt(), "startTick" to r[1], "frames" to r[2], "sampleRate" to r[3].toInt()) else null,
        "startTick" to r[1],
        "notes" to notes,
      )
    }

    // ---------------- audio assets ----------------

    AsyncFunction("importAudio") { uri: String ->
      val audio = AudioDecoder.decode(context, Uri.parse(uri), maxSeconds = 180)
      val id = DawNative.nativeAddAsset(audio.stereo, audio.sampleRate)
      if (id < 0) throw IllegalStateException("File decoded to no audio")
      mapOf("assetId" to id, "frames" to audio.frames, "sampleRate" to audio.sampleRate)
    }
    Function("getAssetPeaks") { id: Int, start: Double, end: Double, buckets: Int ->
      DawNative.nativeGetAssetPeaks(id, start.toLong(), end.toLong(), buckets)
    }

    // ---------------- views ----------------

    View(PadGridView::class) {
      Name("PadGridView")
      Events("onPadDown", "onPadUp")
      Prop("slot") { view: PadGridView, slot: Int -> view.slot = slot }
      Prop("labels") { view: PadGridView, labels: List<String> -> view.labels = labels }
      Prop("selectedPad") { view: PadGridView, pad: Int -> view.selectedPad = pad }
      Prop("haptics") { view: PadGridView, on: Boolean -> view.haptics = on }
      Prop("lightColors") { view: PadGridView, c: List<String> -> view.lightColors = c }
      Prop("lightModes") { view: PadGridView, m: List<Int> -> view.lightModes = m }
      Prop("muted") { view: PadGridView, on: Boolean -> view.muted = on }
      Prop("badges") { view: PadGridView, b: List<String> -> view.badges = b }
      Prop("palette") { view: PadGridView, p: List<String> -> view.palette = p }
    }

    View(KeyboardView::class) {
      Name("KeyboardView")
      Events("onNotes")
      Prop("slot") { view: KeyboardView, slot: Int -> view.slot = slot }
      Prop("baseNote") { view: KeyboardView, note: Int -> view.baseNote = note }
      Prop("octaves") { view: KeyboardView, n: Int -> view.octaves = n }
      Prop("rows") { view: KeyboardView, n: Int -> view.rows = n }
      Prop("lit") { view: KeyboardView, v: List<Int> -> view.lit = v.toIntArray() }
      Prop("hold") { view: KeyboardView, v: List<Int> -> view.hold = v.toIntArray() }
      Prop("marks") { view: KeyboardView, v: List<String> -> view.marks = v }
      Prop("scale") { view: KeyboardView, v: List<Int> -> view.scale = v.toIntArray() }
      Prop("chord") { view: KeyboardView, v: List<Int> -> view.chord = v.toIntArray() }
      Prop("chordSteps") { view: KeyboardView, n: Int -> view.chordSteps = n }
      Prop("strum") { view: KeyboardView, ms: Int -> view.strum = ms }
      Prop("arp") { view: KeyboardView, mode: Int -> view.arp = mode }
      Prop("arpStep") { view: KeyboardView, ms: Int -> view.arpStep = ms }
      Prop("arpOctaves") { view: KeyboardView, n: Int -> view.arpOctaves = n }
      Prop("arpPattern") { view: KeyboardView, v: List<Int> -> view.arpPattern = v.toIntArray() }
    }
  }

  private fun info(): Map<String, Any> {
    DawNative.nativeCollectGarbage()
    val v = DawNative.nativeGetInfo()
    return mapOf(
      "running" to (v[0] == 1.0),
      "sampleRate" to v[1].toInt(),
      "framesPerBurst" to v[2].toInt(),
      "bufferSizeFrames" to v[3].toInt(),
      "api" to if (v[4] == 1.0) "AAudio" else "OpenSL ES",
      "exclusive" to (v[5] == 1.0),
      "outputLatencyMs" to v[6],
      "xruns" to v[7].toInt(),
      "activeVoices" to v[8].toInt(),
    )
  }
}
