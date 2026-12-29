package chat.refract.nativeimagepaste

import android.content.ClipData
import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.util.Log
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Turns images given to the message input (the Paste menu, a keyboard's GIFs,
 * drag and drop) into files. Text carries on to the input as usual.
 */
class NativeImagePasteModule : Module() {
  /** Cancelling [job] drops images still being read, so they can't attach to another conversation. */
  private class Binding(val input: EditText, val job: Job)

  // only touched on the main thread
  private val bindings = mutableMapOf<Int, Binding>()

  override fun definition() = ModuleDefinition {
    Name("RefractNativeImagePaste")
    Events("onPaste")

    AsyncFunction("bind") { reactTag: Int ->
      if (reactTag !in bindings) bindings[reactTag] = bind(reactTag, findInput(reactTag))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("unbind") { reactTag: Int ->
      bindings.remove(reactTag)?.let {
        it.job.cancel()
        ViewCompat.setOnReceiveContentListener(it.input, null, null)
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun findInput(reactTag: Int): EditText {
    val context = appContext.reactContext as? ReactContext ?: throw NativeImagePasteViewException()
    val view = try {
      UIManagerHelper.getUIManagerForReactTag(context, reactTag)?.resolveView(reactTag)
    } catch (_: RuntimeException) {
      null // React Native throws for a tag that isn't mounted
    }
    return view as? EditText ?: throw NativeImagePasteViewException()
  }

  private fun bind(reactTag: Int, input: EditText): Binding {
    val scope = appContext.mainQueue
    val job = SupervisorJob(scope.coroutineContext[Job])
    val resolver = input.context.contentResolver
    ViewCompat.setOnReceiveContentListener(input, arrayOf("image/*")) { _, payload ->
      val parts = payload.partition { item -> imageType(resolver, payload, item) != null }
      parts.first?.let { images -> scope.launch(job) { save(reactTag, resolver, images) } }
      parts.second
    }
    // a keyboard already open learns that the input takes images
    input.context.getSystemService(InputMethodManager::class.java)?.restartInput(input)
    return Binding(input, job)
  }

  private fun imageType(resolver: ContentResolver, payload: ContentInfoCompat, item: ClipData.Item): String? {
    val uri = item.uri?.takeIf { it.scheme == ContentResolver.SCHEME_CONTENT } ?: return null
    val description = payload.clip.description
    val type = resolver.getType(uri) ?: if (description.mimeTypeCount > 0) description.getMimeType(0) else null
    return type?.takeIf { it.startsWith("image/") }
  }

  /** Takes the whole payload: a keyboard's permission to read its image ends when that is released. */
  private suspend fun save(reactTag: Int, resolver: ContentResolver, images: ContentInfoCompat) {
    val folder = File(appContext.cacheDirectory, "attachments/pasted")
    for (index in 0 until minOf(images.clip.itemCount, MAX_IMAGES)) {
      val item = images.clip.getItemAt(index)
      val extension = EXTENSIONS[imageType(resolver, images, item)]
      val file = File(folder, "pasted-${UUID.randomUUID()}.${extension ?: "jpg"}")
      try {
        withContext(Dispatchers.IO) {
          folder.mkdirs()
          if (extension != null) copy(resolver, item.uri, file) else convert(resolver, item.uri, file)
        }
        val mimeType = if (file.extension == "jpg") "image/jpeg" else "image/${file.extension}"
        val saved = mapOf("uri" to Uri.fromFile(file).toString(), "name" to file.name, "mimeType" to mimeType)
        sendEvent("onPaste", mapOf("reactTag" to reactTag, "files" to listOf(saved)))
      } catch (error: Exception) {
        file.delete()
        if (error is CancellationException) throw error
        Log.w(TAG, "couldn't read a pasted image", error)
        val message = "The pasted image couldn't be read. Try copying it again."
        sendEvent("onPaste", mapOf("reactTag" to reactTag, "error" to message))
      }
    }
  }

  /** The original bytes, which keeps a GIF moving. */
  private fun copy(resolver: ContentResolver, uri: Uri, file: File) {
    val input = resolver.openInputStream(uri) ?: throw IOException("The image has no content")
    input.use { from -> file.outputStream().use { from.copyTo(it) } }
  }

  /** HEIC and the like become JPEG, as they do from the photo picker. */
  private fun convert(resolver: ContentResolver, uri: Uri, file: File) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) throw IOException("This Android can't convert the image")
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri))
    val written = file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
    if (!written) throw IOException("The image couldn't be converted")
  }

  private companion object {
    const val TAG = "RefractNativeImagePaste"
    const val MAX_IMAGES = 10
    val EXTENSIONS = mapOf(
      "image/png" to "png",
      "image/jpeg" to "jpg",
      "image/jpg" to "jpg",
      "image/gif" to "gif",
      "image/webp" to "webp",
    )
  }
}

private class NativeImagePasteViewException :
  CodedException("ERR_NATIVE_IMAGE_PASTE_VIEW", "The message input is not mounted for native image paste.", null)
