package expo.modules.dawengine

import android.Manifest
import android.content.Context
import android.media.AudioManager
import android.net.Uri
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DawEngineModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var userStarted = false

  override fun definition() = ModuleDefinition {
    Name("DawEngine")

    OnCreate {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val rate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
      val burst = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 192
      DawNative.nativeSetDefaultStreamValues(rate, burst)
    }

    OnActivityEntersBackground {
      if (userStarted) {
        DawNative.nativeStop()
        DawNative.nativeShutdown()
      }
    }
    OnActivityEntersForeground { if (userStarted) DawNative.nativeStart() }
    OnDestroy {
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
    AsyncFunction("startRecording") { audio: Boolean ->
      if (!DawNative.nativeStartRecording(audio)) {
        throw IllegalStateException(if (audio) "Could not open the microphone" else "Audio engine not running")
      }
    }
    AsyncFunction("stopRecording") {
      val r = DawNative.nativeStopRecording()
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
      Events("onPadDown")
      Prop("slot") { view: PadGridView, slot: Int -> view.slot = slot }
      Prop("labels") { view: PadGridView, labels: List<String> -> view.labels = labels }
      Prop("selectedPad") { view: PadGridView, pad: Int -> view.selectedPad = pad }
      Prop("haptics") { view: PadGridView, on: Boolean -> view.haptics = on }
    }

    View(KeyboardView::class) {
      Name("KeyboardView")
      Prop("slot") { view: KeyboardView, slot: Int -> view.slot = slot }
      Prop("baseNote") { view: KeyboardView, note: Int -> view.baseNote = note }
      Prop("octaves") { view: KeyboardView, n: Int -> view.octaves = n }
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
