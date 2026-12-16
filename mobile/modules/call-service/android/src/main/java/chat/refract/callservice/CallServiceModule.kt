package chat.refract.callservice

import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Starts and stops the foreground service that keeps a call alive while the
 * app is in the background. Android stops a backgrounded app's microphone and
 * network after a while unless a foreground service says it is in use.
 */
class CallServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RefractCallService")

    Function("start") { title: String, text: String, microphone: Boolean, camera: Boolean ->
      val context = appContext.reactContext ?: return@Function false
      val intent = Intent(context, CallService::class.java)
        .putExtra(CallService.EXTRA_TITLE, title)
        .putExtra(CallService.EXTRA_TEXT, text)
        .putExtra(CallService.EXTRA_MICROPHONE, microphone)
        .putExtra(CallService.EXTRA_CAMERA, camera)
      ContextCompat.startForegroundService(context, intent)
      true
    }

    Function("stop") {
      val context = appContext.reactContext ?: return@Function null
      context.stopService(Intent(context, CallService::class.java))
    }
  }
}
