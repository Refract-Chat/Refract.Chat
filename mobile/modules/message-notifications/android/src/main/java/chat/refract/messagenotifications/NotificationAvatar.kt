package chat.refract.messagenotifications

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.os.SystemClock
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.net.URL
import java.util.concurrent.TimeUnit

/** Public profile thumbnails only: no cookies, tokens, disk persistence, or unbounded image decoding. */
internal object NotificationAvatar {
  private const val MAX_BYTES = 512 * 1024
  private const val SIZE = 128
  private const val BUDGET_MS = 2500L
  private const val CACHE_MS = 15 * 60 * 1000L
  private var generation = 0
  // Deliberately separate from React Native's authenticated HTTP client and the JVM CookieHandler.
  private val client = OkHttpClient.Builder()
    .cookieJar(CookieJar.NO_COOKIES)
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .connectTimeout(1200, TimeUnit.MILLISECONDS)
    .readTimeout(1200, TimeUnit.MILLISECONDS)
    .callTimeout(BUDGET_MS, TimeUnit.MILLISECONDS)
    .build()
  private val cache = object : LinkedHashMap<String, Pair<Long, Bitmap>>(32, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<Long, Bitmap>>?): Boolean = size > 32
  }

  fun load(address: String, instance: String): Bitmap? {
    if (address.length > 2048) return null
    val now = SystemClock.elapsedRealtime()
    val startedGeneration = synchronized(cache) {
      cache[address]?.takeIf { now - it.first < CACHE_MS }?.let { return it.second }
      generation
    }
    return runCatching {
      val origin = URL(instance)
      var url = URL(address)
      val deadline = now + BUDGET_MS
      repeat(3) {
        if (!allowed(url, origin)) return null
        val remaining = (deadline - SystemClock.elapsedRealtime()).toInt()
        if (remaining <= 0) return null
        val call = client.newCall(Request.Builder().url(url).header("Accept", "image/*").build())
        call.timeout().timeout(remaining.toLong(), TimeUnit.MILLISECONDS)
        call.execute().use { response ->
          if (response.code in 300..399) {
            val location = response.header("Location") ?: return null
            url = URL(url, location)
          } else {
            val body = response.body ?: return null
            if (response.code != 200 || body.contentLength() > MAX_BYTES) return null
            val bytes = body.byteStream().use { stream ->
              val output = ByteArrayOutputStream()
              val buffer = ByteArray(8192)
              while (true) {
                if (SystemClock.elapsedRealtime() >= deadline) return null
                val count = stream.read(buffer)
                if (count < 0) break
                if (output.size() + count > MAX_BYTES) return null
                output.write(buffer, 0, count)
              }
              output.toByteArray()
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth !in 1..4096 || bounds.outHeight !in 1..4096) return null
            val options = BitmapFactory.Options().apply {
              inSampleSize = 1
              while (maxOf(bounds.outWidth, bounds.outHeight) / inSampleSize > SIZE * 2) inSampleSize *= 2
            }
            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
            val bitmap = Bitmap.createScaledBitmap(decoded, SIZE, SIZE, true)
            synchronized(cache) {
              if (generation == startedGeneration) cache[address] = SystemClock.elapsedRealtime() to bitmap
            }
            return bitmap
          }
        }
      }
      null
    }.getOrNull()
  }

  fun appBitmap(context: Context): Bitmap? = runCatching {
    val icon = context.packageManager.getApplicationIcon(context.packageName)
    Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888).also {
      icon.setBounds(0, 0, SIZE, SIZE)
      icon.draw(Canvas(it))
    }
  }.getOrNull()

  fun clear() = synchronized(cache) {
    generation++
    cache.clear()
  }

  private fun allowed(url: URL, origin: URL): Boolean {
    if (url.userInfo != null || url.ref != null) return false
    if (url.protocol == "https") return true
    return url.protocol == "http" && origin.protocol == "http" && url.host.equals(origin.host, ignoreCase = true) &&
      url.port.let { if (it == -1) url.defaultPort else it } == origin.port.let { if (it == -1) origin.defaultPort else it }
  }
}
