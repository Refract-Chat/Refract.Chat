package chat.refract.callservice

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/** An ongoing "in a call" notification that holds the call open in the background. */
class CallService : Service() {
  companion object {
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    const val EXTRA_MICROPHONE = "microphone"
    const val EXTRA_CAMERA = "camera"

    private const val CHANNEL_ID = "refract_call"
    private const val NOTIFICATION_ID = 7341
    private const val TAG = "RefractCallService"
    // the Fusion accent (#70e3ff), which tints the crystal in the notification shade
    private const val ACCENT = 0xFF70E3FF.toInt()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "In a call"
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val microphone = intent?.getBooleanExtra(EXTRA_MICROPHONE, false) ?: false
    val camera = intent?.getBooleanExtra(EXTRA_CAMERA, false) ?: false

    ensureChannel()

    // tapping the notification brings the app back as it was
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    val open = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    val notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(R.drawable.refract_call_notification)
      .setColor(ACCENT)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(open)
      .build()

    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType(microphone, camera))
    } catch (error: Exception) {
      // Android 14 refuses a microphone or camera service without that
      // permission granted; listening only still needs keeping alive
      Log.w(TAG, "starting as a microphone/camera service failed, falling back to playback", error)
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType(false, false))
    }
    return START_NOT_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // the app was swiped away: the call went with it
    stopSelf()
  }

  private fun serviceType(microphone: Boolean, camera: Boolean): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return 0
    var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    if (microphone) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (camera) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    return type
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "Calls", NotificationManager.IMPORTANCE_LOW).apply {
      description = "Shown while you're in a voice call"
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }
}
