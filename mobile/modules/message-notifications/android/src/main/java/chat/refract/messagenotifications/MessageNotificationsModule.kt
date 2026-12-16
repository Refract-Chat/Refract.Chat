package chat.refract.messagenotifications

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Autolinks the native notification receiver; presentation does not need a running JS bridge. */
class MessageNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RefractMessageNotifications")
    Function("clear") {
      appContext.reactContext?.let { MessagePresentationDelegate(it).clearMessages() }
    }
    Function("dismissEvent") { identifier: String, messageId: Double, sentAt: Double ->
      appContext.reactContext?.let {
        MessagePresentationDelegate(it).dismissEvent(identifier, messageId.toLong().toString(), sentAt.toLong())
      } ?: false
    }
  }
}
