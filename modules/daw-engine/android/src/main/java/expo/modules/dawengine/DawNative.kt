package expo.modules.dawengine

/**
 * JNI surface over the C++ engine. Note on/off and transport calls only push onto a lock-free
 * queue that the audio thread drains at the start of each buffer, so they never block.
 */
object DawNative {
  init {
    System.loadLibrary("dawengine")
  }

  const val NUM_PADS = 16
  const val PAD_BASE_NOTE = 36

  @JvmStatic external fun nativeSetDefaultStreamValues(sampleRate: Int, framesPerBurst: Int)
  @JvmStatic external fun nativeStart(): Boolean
  @JvmStatic external fun nativeShutdown()
  @JvmStatic external fun nativeCollectGarbage()
  @JvmStatic external fun nativeGetInfo(): DoubleArray

  @JvmStatic external fun nativeSetSong(data: DoubleArray): Boolean
  @JvmStatic external fun nativeSetTrackInstrument(slot: Int, type: Int): Boolean
  @JvmStatic external fun nativeSetSynthParams(slot: Int, values: FloatArray)

  @JvmStatic external fun nativeSamplerLoadPcm(slot: Int, pad: Int, stereo: FloatArray, sampleRate: Int): Boolean
  @JvmStatic external fun nativeSamplerClearPad(slot: Int, pad: Int)
  @JvmStatic external fun nativeSamplerCopyPad(slot: Int, src: Int, dst: Int)
  @JvmStatic external fun nativeSamplerSetPadParams(
    slot: Int, pad: Int, gain: Float, pitch: Float, gate: Boolean, mono: Boolean, start: Long, end: Long,
  )
  @JvmStatic external fun nativeSamplerSetTimeLock(slot: Int, pad: Int, on: Boolean)
  @JvmStatic external fun nativeSamplerPreview(slot: Int, pad: Int, start: Long, end: Long)
  @JvmStatic external fun nativeSamplerGetSampleInfo(slot: Int, pad: Int): DoubleArray
  @JvmStatic external fun nativeSamplerGetPeaks(slot: Int, pad: Int, start: Long, end: Long, buckets: Int): FloatArray

  @JvmStatic external fun nativeNoteOn(slot: Int, pitch: Int, velocity: Float)
  @JvmStatic external fun nativePreviewNote(slot: Int, pitch: Int, velocity: Float, pan: Float, cents: Float)
  @JvmStatic external fun nativeNoteOff(slot: Int, pitch: Int)
  @JvmStatic external fun nativeAllNotesOff()

  @JvmStatic external fun nativePlay()
  @JvmStatic external fun nativeStop()
  @JvmStatic external fun nativeSetPosition(tick: Double)
  @JvmStatic external fun nativeSetMetronome(on: Boolean)
  @JvmStatic external fun nativeGetTransport(): DoubleArray
  /** source: 0 = MIDI only, 1 = microphone, 2 = phone audio (fed via nativeWriteCapture) */
  @JvmStatic external fun nativeStartRecording(source: Int): Boolean
  @JvmStatic external fun nativeWriteCapture(stereo: FloatArray, frames: Int)
  @JvmStatic external fun nativeStopRecording(): DoubleArray
  @JvmStatic external fun nativeTakeRecordedNotes(): DoubleArray

  /** Notes the sequencer holds on a slot now: [bits 0-63, bits 64-127]. */
  @JvmStatic external fun nativeGetSequencedNotes(slot: Int): LongArray

  /** SoundFont tracks: "bank\tprogram\tname" per preset, or a single "!error". */
  @JvmStatic external fun nativeLoadSoundFont(slot: Int, path: String): Array<String>
  @JvmStatic external fun nativeSetSoundFontPreset(slot: Int, index: Int)

  /** MIDI out tracks: (slot, status, data1, data2) per message into out; returns the count. */
  @JvmStatic external fun nativeDrainMidi(out: IntArray): Int

  @JvmStatic external fun nativeAddAsset(stereo: FloatArray, sampleRate: Int): Int
  @JvmStatic external fun nativeGetAssetPeaks(id: Int, start: Long, end: Long, buckets: Int): FloatArray
}
