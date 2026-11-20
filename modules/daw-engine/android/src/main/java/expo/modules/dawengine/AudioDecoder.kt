package expo.modules.dawengine

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.nio.ByteOrder

/** Decoded audio as interleaved stereo floats. */
class DecodedAudio(val stereo: FloatArray, val sampleRate: Int) {
  val frames: Int get() = stereo.size / 2
}

/**
 * Decodes any format Android's MediaCodec supports (WAV, MP3, AAC/M4A, FLAC, OGG, Opus...) into
 * memory as stereo float. Samples are fully preloaded so playback never touches the disk.
 */
object AudioDecoder {
  private const val TIMEOUT_US = 10_000L
  fun decode(context: Context, uri: Uri, maxSeconds: Int = 60): DecodedAudio {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(context, uri, null)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IllegalArgumentException("No audio track found")
      extractor.selectTrack(track)

      val inFormat = extractor.getTrackFormat(track)
      val mime = inFormat.getString(MediaFormat.KEY_MIME)!!
      var sampleRate = inFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var channels = inFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      var encoding = AudioFormat.ENCODING_PCM_16BIT

      val codec = MediaCodec.createDecoderByType(mime)
      try {
        codec.configure(inFormat, null, null, 0)
        codec.start()

        var out = FloatArray(1 shl 16)
        var outLen = 0
        val maxFloats = maxSeconds.toLong() * sampleRate * 2
        val info = MediaCodec.BufferInfo()
        var inputDone = false
        var outputDone = false

        while (!outputDone) {
          if (!inputDone) {
            val inIndex = codec.dequeueInputBuffer(TIMEOUT_US)
            if (inIndex >= 0) {
              val buf = codec.getInputBuffer(inIndex)!!
              val size = extractor.readSampleData(buf, 0)
              if (size < 0) {
                codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                inputDone = true
              } else {
                codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, 0)
                extractor.advance()
              }
            }
          }

          val outIndex = codec.dequeueOutputBuffer(info, TIMEOUT_US)
          when {
            outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
              val f = codec.outputFormat
              sampleRate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
              channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
              if (f.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                encoding = f.getInteger(MediaFormat.KEY_PCM_ENCODING)
              }
            }
            outIndex >= 0 -> {
              val buf = codec.getOutputBuffer(outIndex)!!.order(ByteOrder.nativeOrder())
              buf.position(info.offset)
              buf.limit(info.offset + info.size)

              val bytesPerSample = if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 4 else 2
              val frameCount = info.size / (bytesPerSample * channels)
              val needed = outLen + frameCount * 2
              if (needed > out.size) out = out.copyOf(maxOf(needed, out.size * 2))

              for (i in 0 until frameCount) {
                val l: Float
                val r: Float
                if (encoding == AudioFormat.ENCODING_PCM_FLOAT) {
                  l = buf.float
                  r = if (channels > 1) buf.float else l
                  repeat(maxOf(0, channels - 2)) { buf.float }
                } else {
                  l = buf.short / 32768f
                  r = if (channels > 1) buf.short / 32768f else l
                  repeat(maxOf(0, channels - 2)) { buf.short }
                }
                out[outLen++] = l
                out[outLen++] = r
              }

              codec.releaseOutputBuffer(outIndex, false)
              if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0 || outLen.toLong() >= maxFloats) {
                outputDone = true
              }
            }
          }
        }

        if (outLen < 4) throw IllegalArgumentException("File decoded to no audio")
        return DecodedAudio(out.copyOf(minOf(outLen.toLong(), maxFloats).toInt()), sampleRate)
      } finally {
        try { codec.stop() } catch (_: Exception) {}
        codec.release()
      }
    } finally {
      extractor.release()
    }
  }
}
