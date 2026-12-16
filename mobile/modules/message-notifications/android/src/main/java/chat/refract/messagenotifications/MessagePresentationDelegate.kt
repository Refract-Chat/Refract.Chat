package chat.refract.messagenotifications

import android.app.NotificationManager
import android.app.Notification as AndroidNotification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Parcel
import android.os.SystemClock
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.graphics.drawable.IconCompat
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.presentation.builders.ExpoNotificationBuilder
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

/** A conversation has one Expo notification, so tapping/replying always uses its latest message route. */
internal class MessagePresentationDelegate(context: Context) : ExpoPresentationDelegate(context) {
  private val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private val compat = NotificationManagerCompat.from(context)

  override fun presentNotification(notification: Notification, behavior: NotificationBehaviorRecord?) {
    val request = notification.notificationRequest
    val data = request.content.body
    if (behavior?.shouldPresentAlert == false || data == null || !isMessage(data) ||
      !request.identifier.startsWith("refract.message.")) {
      super.presentNotification(notification, behavior)
      return
    }

    val timestamp = data.optLong("sentAt", System.currentTimeMillis())
    val messageId = data.optLong("messageId").toString()
    val ticket = PendingMessage(request.identifier, groupOf(data), messageId, timestamp)
    synchronized(lock) { pending.add(ticket) }
    try {
      val preview = data.optString("preview", "legacy")
      val sender = if (preview == "none") null else data.optJSONObject("sender")
      // A slow image must not block dismissal/sign-out. Its ticket is invalidated by either.
      val avatar = sender?.optString("avatarUrl")?.takeIf { it.isNotBlank() }?.let {
        NotificationAvatar.load(it, data.optString("instanceUrl"))
      }
      synchronized(lock) {
        if (!pending.remove(ticket)) return
        val tag = request.identifier
        val group = ticket.group
        val previous = shownMessages()[tag]
        val older = previous != null && after(
          previous.extras.getLong(EXTRA_SENT_AT), previous.extras.getString(EXTRA_MESSAGE_ID).orEmpty(), timestamp, messageId,
        )
        val samePrivacy = previous != null && previous.extras.getString(EXTRA_PREVIEW) == preview &&
          previous.extras.getBoolean(EXTRA_HAS_SENDER) == (sender != null)
        // A delayed push must not restore content hidden by a newer notification's privacy setting.
        if (older && !samePrivacy) return

        val history = if (samePrivacy && sender != null) {
          NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(previous!!)?.messages.orEmpty()
        } else emptyList()
        if (samePrivacy && previous?.extras?.getString(EXTRA_MESSAGE_ID) == messageId) return
        if (history.any { it.extras.getString(EXTRA_MESSAGE_ID) == messageId }) return

        // Expo's action PendingIntents are keyed by request id. Give each event its own id so an open
        // reply box can never be retargeted by a later message. Display/dismissal still use the stable tag.
        val base = if (older) previous!! else runBlocking {
          val eventRequest = NotificationRequest("$tag#event:$messageId:$timestamp", request.content, request.trigger)
          super.createNotification(Notification(eventRequest), behavior).also { built ->
            val parcel = Parcel.obtain()
            try {
              request.writeToParcel(parcel, 0)
              built.extras.putByteArray(ExpoNotificationBuilder.EXTRAS_MARSHALLED_NOTIFICATION_REQUEST_KEY, parcel.marshall())
            } finally {
              parcel.recycle()
            }
          }
        }
        if (!compat.areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          manager.getNotificationChannel(base.channelId)?.importance == NotificationManager.IMPORTANCE_NONE) return
        val builder = NotificationCompat.Builder(context, base)
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setGroup(group)
          .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
          // JS dismissEvent compares the tapped/replied event atomically; auto-cancel would remove a newer card first.
          .setAutoCancel(false)
        builder.clearActions()
        for (index in 0 until NotificationCompat.getActionCount(base)) {
          val action = NotificationCompat.getAction(base, index) ?: continue
          builder.addAction(if (!action.remoteInputs.isNullOrEmpty()) {
            NotificationCompat.Action.Builder(action)
              .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
              .setAllowGeneratedReplies(true)
              .setAuthenticationRequired(true)
              .build()
          } else action)
        }
        if (!older) {
          builder.setWhen(timestamp)
            .setDeleteIntent(deleteIntent(group, tag, false, messageId, timestamp))
          builder.addExtras(Bundle().apply {
            putString(EXTRA_GROUP, group)
            putString(EXTRA_PREVIEW, preview)
            putString(EXTRA_MESSAGE_ID, messageId)
            putBoolean(EXTRA_HAS_SENDER, sender != null)
            putLong(EXTRA_SENT_AT, timestamp)
          })
        } else {
          builder.setSilent(true)
        }

        if (sender != null) {
          val person = Person.Builder()
            .setName(sender.optString("name").ifBlank { "Refract.Chat" })
            .setKey("${data.optString("instanceUrl")}/users/${sender.optLong("id")}")
            .setIcon(avatar?.let(IconCompat::createWithBitmap) ?: appIcon())
            .build()
          val incoming = NotificationCompat.MessagingStyle.Message(request.content.text ?: "", timestamp, person)
          incoming.extras.putString(EXTRA_MESSAGE_ID, messageId)
          val messages = (history + incoming).sortedWith(compareBy<NotificationCompat.MessagingStyle.Message>(
            { it.timestamp }, { it.extras.getString(EXTRA_MESSAGE_ID)?.toLongOrNull() ?: 0L },
          )).takeLast(MAX_MESSAGES)
          val title = if (older) {
            NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(previous!!)?.conversationTitle
          } else data.optString("conversationTitle").takeIf { it.isNotBlank() }
          val style = NotificationCompat.MessagingStyle(Person.Builder().setName("You").setKey("$group/self").build())
            .setGroupConversation(!title.isNullOrBlank())
          if (!title.isNullOrBlank()) style.setConversationTitle(title)
          messages.forEach(style::addMessage)
          builder.setStyle(style).setNumber(messages.size)
          if (!older) builder.setLargeIcon(avatar ?: NotificationAvatar.appBitmap(context))
        }

        builder.addExtras(Bundle().apply { putString(EXTRA_REVISION, UUID.randomUUID().toString()) })
        val shown = builder.build()
        removed.remove(tag)
        posted[tag] = PendingPost(shown, SystemClock.elapsedRealtime() + OVERLAY_MS)
        compat.notify(tag, 0, shown)
        refreshSummariesLocked()
      }
    } finally {
      synchronized(lock) { pending.remove(ticket) }
    }
  }

  override fun dismissNotifications(identifiers: Collection<String>) {
    synchronized(lock) {
      val ordinary = identifiers.filterNot { identifier ->
        val event = eventOf(identifier)
        if (event == null) false else {
          dismissEvent(identifier, event.first, event.second)
          true
        }
      }
      pending.removeAll { it.tag in ordinary }
      ordinary.filter { it.startsWith("refract.message.") }.forEach { tag ->
        removed[tag] = SystemClock.elapsedRealtime() + OVERLAY_MS
        posted.remove(tag)
      }
      super.dismissNotifications(ordinary)
      refreshSummariesLocked()
    }
  }

  override fun dismissAllNotifications() {
    synchronized(lock) {
      pending.clear()
      shownMessages().keys.forEach { removed[it] = SystemClock.elapsedRealtime() + OVERLAY_MS }
      posted.clear()
      super.dismissAllNotifications()
    }
  }

  fun clearMessages() {
    synchronized(lock) {
      pending.clear()
      shownMessages().keys.forEach(::cancelMessage)
      manager.activeNotifications.filter { it.notification.extras.getBoolean(EXTRA_IS_SUMMARY) }
        .forEach { compat.cancel(it.tag, it.id) }
      NotificationAvatar.clear()
    }
  }

  /** Atomically leave a later message's card and in-flight download in place after replying to an older one. */
  fun dismissEvent(identifier: String, messageId: String, sentAt: Long): Boolean {
    if (!identifier.startsWith("refract.message.")) return false
    val tag = identifier.substringBefore("#event:")
    synchronized(lock) {
      pending.removeAll { it.tag == tag && !after(it.timestamp, it.messageId, sentAt, messageId) }
      val current = shownMessages()[tag]
      if (current != null && current.extras.getString(EXTRA_MESSAGE_ID) == messageId && current.extras.getLong(EXTRA_SENT_AT) == sentAt) {
        cancelMessage(tag)
      }
      refreshSummariesLocked()
    }
    return true
  }

  override fun getNotification(statusBarNotification: StatusBarNotification): Notification? {
    // Summaries are visual containers, not extra messages for Expo navigation/unread cleanup.
    if (statusBarNotification.notification.extras.getBoolean(EXTRA_IS_SUMMARY)) return null
    return super.getNotification(statusBarNotification)
  }

  fun notificationDismissed(group: String?, tag: String?, summary: Boolean, messageId: String?, sentAt: Long) {
    if (group == null || !group.startsWith(GROUP_PREFIX)) return
    synchronized(lock) {
      if (summary) {
        pending.removeAll { it.group == group && !after(it.timestamp, it.messageId, sentAt, messageId.orEmpty()) }
        shownMessages().filterValues {
          it.extras.getString(EXTRA_GROUP) == group && !after(
              it.extras.getLong(EXTRA_SENT_AT), it.extras.getString(EXTRA_MESSAGE_ID).orEmpty(),
              sentAt, messageId.orEmpty(),
            )
        }
          .keys.forEach(::cancelMessage)
      } else if (tag != null && messageId != null) {
        dismissEvent(tag, messageId, sentAt)
      }
      refreshSummariesLocked()
    }
  }

  fun refreshSummaries() = synchronized(lock) { refreshSummariesLocked() }

  /** notify/cancel enqueue work in Android; overlay just-issued operations until its snapshot catches up. */
  private fun shownMessages(): MutableMap<String, AndroidNotification> {
    val system = manager.activeNotifications.filter {
      it.tag != null && it.notification.extras.containsKey(EXTRA_GROUP) && !it.notification.extras.getBoolean(EXTRA_IS_SUMMARY)
    }.associate { it.tag!! to it.notification }.toMutableMap()
    val now = SystemClock.elapsedRealtime()
    removed.entries.removeAll { it.value <= now }
    posted.entries.removeAll { (tag, post) ->
      post.expires <= now || system[tag]?.extras?.getString(EXTRA_REVISION) == post.notification.extras.getString(EXTRA_REVISION)
    }
    removed.keys.forEach(system::remove)
    posted.forEach { (tag, post) -> system[tag] = post.notification }
    return system
  }

  private fun cancelMessage(tag: String) {
    removed[tag] = SystemClock.elapsedRealtime() + OVERLAY_MS
    posted.remove(tag)
    compat.cancel(tag, 0)
  }

  private fun refreshSummariesLocked() {
    val active = manager.activeNotifications
    val children = shownMessages().values.groupBy { it.extras.getString(EXTRA_GROUP)!! }
    active.filter { it.notification.extras.getBoolean(EXTRA_IS_SUMMARY) }.forEach {
      if (children[it.notification.extras.getString(EXTRA_GROUP)].isNullOrEmpty()) compat.cancel(it.tag, it.id)
    }
    // Keep a summary for a singleton too: cancelling a group's summary can cancel its remaining child.
    children.forEach { (group, conversations) ->
      val ordered = conversations.sortedWith(compareByDescending<AndroidNotification> {
        it.extras.getLong(EXTRA_SENT_AT)
      }.thenByDescending { it.extras.getString(EXTRA_MESSAGE_ID)?.toLongOrNull() ?: 0L })
      val latest = ordered.first()
      val style = NotificationCompat.InboxStyle()
      ordered.take(7).forEach {
        val title = NotificationCompat.getContentTitle(it) ?: "New message"
        val body = NotificationCompat.getContentText(it) ?: ""
        style.addLine("$title: $body")
      }
      val summary = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) NotificationCompat.Builder(context, latest.channelId)
        else NotificationCompat.Builder(context))
        .setSmallIcon(smallIcon())
        .setContentTitle("Refract.Chat")
        .setContentText(if (conversations.size == 1) "1 conversation" else "${conversations.size} conversations")
        .setStyle(style)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setGroup(group)
        .setGroupSummary(true)
        .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
        .setSilent(true)
        .setOnlyAlertOnce(true)
        .setAutoCancel(false)
        .setDeleteIntent(deleteIntent(group, "$group.summary", true,
          latest.extras.getString(EXTRA_MESSAGE_ID).orEmpty(), latest.extras.getLong(EXTRA_SENT_AT)))
        .addExtras(Bundle().apply {
          putString(EXTRA_GROUP, group)
          putBoolean(EXTRA_IS_SUMMARY, true)
          putLong(EXTRA_SENT_AT, latest.extras.getLong(EXTRA_SENT_AT))
        })
      context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launch ->
        summary.setContentIntent(PendingIntent.getActivity(
          context, group.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        ))
      }
      compat.notify("$group.summary", 0, summary.build())
    }
  }

  private fun deleteIntent(group: String, tag: String, summary: Boolean, messageId: String, sentAt: Long): PendingIntent {
    val intent = Intent(context, MessageNotificationsService::class.java)
      .setAction(MessageNotificationsService.ACTION_DISMISSED)
      .setData(Uri.Builder().scheme("refract-notification").authority("dismiss").appendPath(tag)
        .appendPath(messageId).appendPath(sentAt.toString()).build())
      .putExtra(MessageNotificationsService.EXTRA_GROUP, group)
      .putExtra(MessageNotificationsService.EXTRA_TAG, tag)
      .putExtra(MessageNotificationsService.EXTRA_SUMMARY, summary)
      .putExtra(MessageNotificationsService.EXTRA_MESSAGE_ID, messageId)
      .putExtra(MessageNotificationsService.EXTRA_SENT_AT, sentAt)
    return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun smallIcon(): Int = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    .takeIf { it != 0 } ?: context.applicationInfo.icon

  private fun appIcon(): IconCompat? = NotificationAvatar.appBitmap(context)?.let(IconCompat::createWithBitmap)

  companion object {
    private val lock = Any()
    private class PendingMessage(val tag: String, val group: String, val messageId: String, val timestamp: Long)
    private val pending = mutableSetOf<PendingMessage>()
    private class PendingPost(val notification: AndroidNotification, val expires: Long)
    private val posted = mutableMapOf<String, PendingPost>()
    private val removed = mutableMapOf<String, Long>()
    private const val OVERLAY_MS = 5000L
    private const val MAX_MESSAGES = 25
    private const val GROUP_PREFIX = "refract.messages."
    private const val EXTRA_GROUP = "refract.messages.group"
    private const val EXTRA_IS_SUMMARY = "refract.messages.summary"
    private const val EXTRA_PREVIEW = "refract.messages.preview"
    private const val EXTRA_HAS_SENDER = "refract.messages.hasSender"
    private const val EXTRA_SENT_AT = "refract.messages.sentAt"
    private const val EXTRA_MESSAGE_ID = "refract.messages.messageId"
    private const val EXTRA_REVISION = "refract.messages.revision"

    private fun isMessage(data: JSONObject): Boolean =
      data.optString("type") in listOf("message", "mention") && data.optLong("messageId") > 0 &&
        data.optLong("channelId") > 0 && data.optLong("userId") > 0 && data.optString("instanceUrl").isNotBlank()

    private fun eventOf(identifier: String): Pair<String, Long>? {
      if (!identifier.startsWith("refract.message.") || !identifier.contains("#event:")) return null
      val fields = identifier.substringAfterLast("#event:").split(":")
      if (fields.size != 2) return null
      return fields[0] to (fields[1].toLongOrNull() ?: return null)
    }

    private fun after(time: Long, id: String, otherTime: Long, otherId: String): Boolean =
      time > otherTime || (time == otherTime && (id.toLongOrNull() ?: 0L) > (otherId.toLongOrNull() ?: 0L))

    private fun groupOf(data: JSONObject): String {
      val scope = "${data.optString("instanceUrl")}\n${data.optLong("userId")}"
      return GROUP_PREFIX + MessageDigest.getInstance("SHA-256").digest(scope.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
    }
  }
}
