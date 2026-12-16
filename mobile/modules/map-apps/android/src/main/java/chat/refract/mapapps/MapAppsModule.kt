package chat.refract.mapapps

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Let Android list every installed app that can display a geographic pin. */
class MapAppsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RefractMapApps")

    AsyncFunction("open") { latitude: Double, longitude: Double ->
      require(latitude.isFinite() && latitude in -90.0..90.0)
      require(longitude.isFinite() && longitude in -180.0..180.0)
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=$latitude,$longitude"))
      if (intent.resolveActivity(activity.packageManager) == null) return@AsyncFunction false
      try {
        activity.startActivity(Intent.createChooser(intent, "Open location in"))
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }.runOnQueue(Queues.MAIN)
  }
}
