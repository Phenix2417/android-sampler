package expo.modules.samplerengine

import android.content.Context
import android.media.AudioManager
import android.net.Uri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SamplerEngineModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile private var userStarted = false

  override fun definition() = ModuleDefinition {
    Name("SamplerEngine")

    OnCreate {
      // Native output rate and burst size, used by Oboe on the OpenSL ES path (Android 7.x).
      val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val rate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
      val burst = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 192
      SamplerNative.nativeSetDefaultStreamValues(rate, burst)
    }

    OnActivityEntersBackground {
      if (userStarted) SamplerNative.nativeStop()
    }

    OnActivityEntersForeground {
      if (userStarted) SamplerNative.nativeStart()
    }

    OnDestroy {
      SamplerNative.nativeStop()
      SamplerNative.nativeCollectGarbage()
    }

    AsyncFunction("start") {
      userStarted = true
      if (!SamplerNative.nativeStart()) throw IllegalStateException("Could not open audio output")
      info()
    }

    AsyncFunction("stop") {
      userStarted = false
      SamplerNative.nativeStop()
    }

    Function("getInfo") { info() }

    AsyncFunction("loadDefaultKit") {
      DefaultKit.build().mapIndexed { pad, sound ->
        SamplerNative.nativeLoadPcm(pad, sound.audio.stereo, sound.audio.sampleRate)
        sound.name
      }
    }

    AsyncFunction("loadSample") { pad: Int, uri: String ->
      require(pad in 0 until SamplerNative.NUM_PADS) { "pad must be 0-15" }
      val audio = AudioDecoder.decode(context, Uri.parse(uri))
      if (!SamplerNative.nativeLoadPcm(pad, audio.stereo, audio.sampleRate)) {
        throw IllegalStateException("Engine queue full, try again")
      }
      mapOf(
        "frames" to audio.frames,
        "sampleRate" to audio.sampleRate,
        "durationMs" to audio.frames * 1000.0 / audio.sampleRate,
      )
    }

    Function("clearPad") { pad: Int -> SamplerNative.nativeClearPad(pad) }

    // For triggering from JS (e.g. MIDI or UI buttons). The on-screen pads don't use this:
    // they call the engine directly from native touch handling.
    Function("trigger") { pad: Int, velocity: Double -> SamplerNative.nativeNoteOn(pad, velocity.toFloat()) }
    Function("release") { pad: Int -> SamplerNative.nativeNoteOff(pad) }

    Function("setPadParams") { pad: Int, gain: Double, pitch: Double, gate: Boolean, mono: Boolean,
                               startFrame: Double, endFrame: Double ->
      SamplerNative.nativeSetPadParams(
        pad, gain.toFloat(), pitch.toFloat(), gate, mono, startFrame.toLong(), endFrame.toLong(),
      )
    }

    // ---- sample editing (waveform, trim, chop) ----

    Function("getSampleInfo") { pad: Int ->
      val v = SamplerNative.nativeGetSampleInfo(pad)
      mapOf("frames" to (v?.get(0)?.toDouble() ?: 0.0), "sampleRate" to (v?.get(1)?.toInt() ?: 0))
    }

    // Returns `buckets` (min, max) pairs of the mono mix over [startFrame, endFrame).
    Function("getPeaks") { pad: Int, startFrame: Double, endFrame: Double, buckets: Int ->
      SamplerNative.nativeGetPeaks(pad, startFrame.toLong(), endFrame.toLong(), buckets) ?: FloatArray(0)
    }

    Function("previewRegion") { pad: Int, startFrame: Double, endFrame: Double ->
      SamplerNative.nativePreviewRegion(pad, startFrame.toLong(), endFrame.toLong())
    }

    // dstPad plays the same audio as srcPad without copying it (chop slices share one buffer).
    Function("copyPad") { srcPad: Int, dstPad: Int ->
      SamplerNative.nativeCopyPad(srcPad, dstPad)
      SamplerNative.nativeCollectGarbage()
    }

    Function("stopAll") { SamplerNative.nativeStopAll() }

    View(PadGridView::class) {
      Events("onPadDown")
      Prop("labels") { view: PadGridView, labels: List<String> -> view.labels = labels }
      Prop("selectedPad") { view: PadGridView, pad: Int -> view.selectedPad = pad }
      Prop("haptics") { view: PadGridView, on: Boolean -> view.haptics = on }
    }
  }

  private fun info(): Map<String, Any> {
    SamplerNative.nativeCollectGarbage()
    val v = SamplerNative.nativeGetInfo()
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
