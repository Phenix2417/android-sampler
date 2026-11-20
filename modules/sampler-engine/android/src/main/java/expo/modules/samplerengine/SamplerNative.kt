package expo.modules.samplerengine

/**
 * Thin JNI surface over the C++ engine. All calls are non-blocking; note on/off just push onto
 * a lock-free queue that the audio thread drains at the start of every buffer.
 */
object SamplerNative {
  init {
    System.loadLibrary("samplerengine")
  }

  @JvmStatic external fun nativeSetDefaultStreamValues(sampleRate: Int, framesPerBurst: Int)
  @JvmStatic external fun nativeStart(): Boolean
  @JvmStatic external fun nativeStop()
  @JvmStatic external fun nativeGetInfo(): DoubleArray
  @JvmStatic external fun nativeLoadPcm(pad: Int, stereoInterleaved: FloatArray, sampleRate: Int): Boolean
  @JvmStatic external fun nativeClearPad(pad: Int)
  @JvmStatic external fun nativeNoteOn(pad: Int, velocity: Float)
  @JvmStatic external fun nativeNoteOff(pad: Int)
  @JvmStatic external fun nativeSetPadParams(pad: Int, gain: Float, pitch: Float, gate: Boolean, mono: Boolean)
  @JvmStatic external fun nativeStopAll()
  @JvmStatic external fun nativeCollectGarbage()

  const val NUM_PADS = 16
}
