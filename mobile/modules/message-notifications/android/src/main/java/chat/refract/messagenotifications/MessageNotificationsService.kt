package chat.refract.messagenotifications

import android.content.Context
import android.content.Intent
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.interfaces.PresentationDelegate

/** Expo still owns delivery, foreground policy, tap/reply intents, and notification serialization. */
class MessageNotificationsService : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate =
    MessagePresentationDelegate(context)

  override fun handleIntent(context: Context, intent: Intent) {
    if (intent.action == ACTION_DISMISSED) {
      MessagePresentationDelegate(context).notificationDismissed(
        intent.getStringExtra(EXTRA_GROUP),
        intent.getStringExtra(EXTRA_TAG),
        intent.getBooleanExtra(EXTRA_SUMMARY, false),
        intent.getStringExtra(EXTRA_MESSAGE_ID),
        intent.getLongExtra(EXTRA_SENT_AT, 0),
      )
    } else {
      super.handleIntent(context, intent)
    }
  }

  override fun onReceiveNotificationResponse(context: Context, intent: Intent) {
    super.onReceiveNotificationResponse(context, intent)
    // Rolled messages are dismissed by JS's event-aware helper; reconcile other Expo notification actions too.
    MessagePresentationDelegate(context).refreshSummaries()
  }

  companion object {
    const val ACTION_DISMISSED = "chat.refract.notifications.DISMISSED"
    const val EXTRA_GROUP = "group"
    const val EXTRA_TAG = "tag"
    const val EXTRA_SUMMARY = "summary"
    const val EXTRA_MESSAGE_ID = "messageId"
    const val EXTRA_SENT_AT = "sentAt"
  }
}
