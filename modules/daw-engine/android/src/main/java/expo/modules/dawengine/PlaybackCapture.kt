package expo.modules.dawengine

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.os.Process
import androidx.annotation.RequiresApi

/**
 * Records what other apps play (YouTube, Chrome, music apps...) with Android's playback-capture
 * API and streams it into the C++ engine's recorder. Our own output is excluded so the DAW
 * doesn't record itself.
 *
 * Android only captures audio marked as media/game/unknown from apps that allow capture.
 */
object PlaybackCapture {
  @Volatile private var running = false
  private var thread: Thread? = null
  var projection: MediaProjection? = null

  val supported get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

  @RequiresApi(Build.VERSION_CODES.Q)
  @SuppressLint("MissingPermission") // RECORD_AUDIO is requested before we get here
  fun start(sampleRate: Int): Boolean {
    val p = projection ?: return false
    stopThread()
    val config = AudioPlaybackCaptureConfiguration.Builder(p)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .excludeUid(Process.myUid())
      .build()
    val format = AudioFormat.Builder()
      .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
      .setSampleRate(sampleRate)
      .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
      .build()
    val minBytes = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
    val record = AudioRecord.Builder()
      .setAudioFormat(format)
      .setBufferSizeInBytes(maxOf(minBytes * 4, sampleRate * 2 * 4 / 5)) // ~200 ms
      .setAudioPlaybackCaptureConfig(config)
      .build()
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      return false
    }
    running = true
    record.startRecording()
    thread = Thread({
      val buf = FloatArray(2048 * 2)
      while (running) {
        val n = record.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
        if (n > 0) DawNative.nativeWriteCapture(buf, n / 2)
      }
      try { record.stop() } catch (_: Exception) {}
      record.release()
    }, "PhoneAudioCapture").apply {
      priority = Thread.MAX_PRIORITY
      start()
    }
    return true
  }

  private fun stopThread() {
    running = false
    thread?.join(1000)
    thread = null
  }

  /** Stops capturing and gives up the screen-capture token (Android asks again next time). */
  fun stop(context: Context) {
    stopThread()
    projection?.stop()
    projection = null
    context.stopService(Intent(context, CaptureService::class.java))
  }
}

/**
 * Foreground service required by Android to hold a MediaProjection (Android 10+; typed
 * "mediaProjection" on 14+). It also keeps the app alive while you're in YouTube.
 */
class CaptureService : Service() {
  companion object {
    const val EXTRA_RESULT_CODE = "resultCode"
    const val EXTRA_DATA = "data"
    private const val CHANNEL = "daw_capture"
    private const val NOTIFICATION_ID = 4711
    /** Called once the projection is ready (or failed). Set by the module before starting us. */
    @Volatile var onReady: ((Boolean, String?) -> Unit)? = null
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Recording phone audio", NotificationManager.IMPORTANCE_LOW))
    }
    val notification: Notification = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this))
      .setContentTitle("Mobile DAW is recording phone audio")
      .setContentText("Play audio in any app, then come back and press stop.")
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .build()

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      // Android 14+: the projection may only be created after the service is in the foreground.
      val code = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
      @Suppress("DEPRECATION")
      val data: Intent? = intent?.getParcelableExtra(EXTRA_DATA)
      val mgr = getSystemService(MediaProjectionManager::class.java)
      val projection = if (data != null) mgr.getMediaProjection(code, data) else null
      if (projection == null) {
        onReady?.invoke(false, "Screen capture permission was not granted")
        stopSelf()
      } else {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
          projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
              PlaybackCapture.projection = null
            }
          }, null)
        }
        PlaybackCapture.projection = projection
        onReady?.invoke(true, null)
      }
    } catch (e: Exception) {
      onReady?.invoke(false, e.message)
      stopSelf()
    }
    onReady = null
    return START_NOT_STICKY
  }
}
