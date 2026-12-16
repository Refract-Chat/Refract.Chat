import CryptoKit
import Foundation
import ImageIO
import Intents
import Security
import UIKit
import UserNotifications

/// Opens Refract's end-to-end encrypted pushes before iOS shows them.
///
/// The relay sends an alert that says only "New notification", with the
/// sealed payload alongside. This decrypts it with the secret the app keeps
/// for its sign-in (shared through the keychain group the config plugin adds
/// to both targets) and turns it into the real notification: title, text,
/// buttons, sound, and the routing data the app reads when it is tapped. If
/// it can't be opened, the placeholder is what shows.
///
/// Mirrors sdk/src/pushCrypto.ts and presentPush in mobile/src/lib/pushTarget.ts.
/// mobile/tests/push-notifications.test.mjs checks these constants against them.
final class NotificationService: UNNotificationServiceExtension {
  // sdk/src/pushCrypto.ts: PUSH_PAYLOAD_AAD, PUSH_PAYLOAD_VERSION
  static let aad = "refract-push-v1"
  static let payloadVersion = 1
  // mobile/src/lib/storage.ts PUSH_KEY_ITEM, as expo-secure-store files it: its service gains ":no-auth"
  static let keychainService = "refract.push:no-auth"
  static let keychainAccount = "pushKey"
  // sdk/src/types/push.ts: PUSH_DELIVERY_FIELDS.payload
  static let payloadField = "payload"
  // mobile/src/lib/pushTarget.ts: CALL_RING_SECONDS
  static let callRingSeconds = 60.0
  // sdk/src/types/push.ts: PushCategory and PushSound
  static let categoryMessage = "refract.message"
  static let categoryMention = "refract.mention"
  static let categoryIncomingCall = "refract.incoming_call"
  static let categoryEventInvitation = "refract.event_invitation"
  static let categoryEventReminder = "refract.event_reminder"
  static let categoryEventReminderFinal = "refract.event_reminder_final"
  static let soundMessage = "danger.wav"
  static let soundMention = "danger.wav"
  static let soundIncomingCall = "call.wav"
  static let soundEvent = "danger.wav"

  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttempt: UNMutableNotificationContent?
  private var fallbackContent: UNNotificationContent?
  private var decryptedKeyFingerprint: Data?
  private var avatarLoader: NotificationAvatarLoader?
  private let completionLock = NSLock()

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    fallbackContent = request.content
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      finish(request.content)
      return
    }
    bestAttempt = content
    guard let payload = open(request.content.userInfo) else {
      finish(content)
      return
    }
    present(payload, in: content)
    // Only real message senders with an available avatar get communication
    // treatment. Hidden previews and system notices keep the Refract icon.
    guard #available(iOS 15.0, *),
      payload["preview"] as? String != "none",
      let type = payload["type"] as? String, ["message", "mention"].contains(type),
      let sender = payload["sender"] as? [String: Any],
      let senderId = sender["id"] as? Int, senderId > 0,
      let senderName = sender["name"] as? String, !senderName.isEmpty,
      let avatarAddress = sender["avatarUrl"] as? String,
      let avatarURL = NotificationAvatarLoader.url(avatarAddress),
      let conversation = Self.conversationIdentifier(payload)
    else {
      finish(content)
      return
    }
    let loader = NotificationAvatarLoader()
    avatarLoader = loader
    loader.load(avatarURL) { [weak self] imageData in
      guard let self else { return }
      guard let imageData else {
        self.finish(content)
        return
      }
      self.presentCommunication(
        payload, senderId: senderId, senderName: senderName,
        avatar: INImage(imageData: imageData), conversation: conversation, content: content
      )
    }
  }

  override func serviceExtensionTimeWillExpire() {
    if let bestAttempt { finish(bestAttempt) }
  }

  /// Download completion, intent donation and expiry can race. Deliver once.
  private func finish(_ content: UNNotificationContent) {
    completionLock.lock()
    let handler = contentHandler
    contentHandler = nil
    completionLock.unlock()
    guard let handler else { return }
    avatarLoader?.cancel()
    // A sign-out/re-registration can happen while downloading. Never present
    // identity from the earlier sign-in after its key has been removed/replaced.
    handler(currentKeyMatches() ? content : (fallbackContent ?? content))
  }

  private func currentKeyMatches() -> Bool {
    guard let expected = decryptedKeyFingerprint else { return true }
    guard let current = key() else { return false }
    return current.withUnsafeBytes { Data(SHA256.hash(data: Data($0))) } == expected
  }

  /// Opaque, stable IDs prevent different accounts or instances sharing a stack.
  private static func scopedIdentifier(_ parts: [String]) -> String {
    let data = (try? JSONSerialization.data(withJSONObject: parts)) ?? Data()
    return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  private static func conversationIdentifier(_ payload: [String: Any]) -> String? {
    guard let instance = payload["instanceUrl"] as? String,
      let recipient = payload["userId"] as? Int, recipient > 0,
      let channel = payload["channelId"] as? Int, channel > 0
    else { return nil }
    return "refract.conversation." + scopedIdentifier([instance, String(recipient), String(channel)])
  }

  /// An event's invitation and its reminder stack together, apart from other events and accounts.
  private static func eventIdentifier(_ payload: [String: Any]) -> String? {
    guard let instance = payload["instanceUrl"] as? String,
      let recipient = payload["userId"] as? Int, recipient > 0,
      let server = payload["serverId"] as? Int, server > 0,
      let event = payload["eventId"] as? Int, event > 0
    else { return nil }
    return "refract.event." + scopedIdentifier([instance, String(recipient), String(server), String(event)])
  }

  /// When an event starts, as this phone writes dates. The instance cannot know the
  /// phone's timezone or language, so it sends the moment and the phone words it.
  /// Mirrors pushEventTime in mobile/src/lib/pushTarget.ts.
  private static func eventTime(_ payload: [String: Any]) -> String? {
    guard let text = payload["startsAt"] as? String else { return nil }
    let shown = DateFormatter()
    if payload["allDay"] as? Bool == true {
      // a calendar date wherever it is read: the day as written, not a moment to convert
      let written = DateFormatter()
      written.locale = Locale(identifier: "en_US_POSIX")
      written.dateFormat = "yyyy-MM-dd"
      guard let day = written.date(from: String(text.prefix(10))) else { return nil }
      shown.setLocalizedDateFormatFromTemplate("EEEdMMM")
      return "\(shown.string(from: day)), all day"
    }
    let precise = ISO8601DateFormatter()
    precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let start = precise.date(from: text) ?? ISO8601DateFormatter().date(from: text) else { return nil }
    shown.setLocalizedDateFormatFromTemplate("EEEdMMMjmm")
    return shown.string(from: start)
  }

  @available(iOS 15.0, *)
  private func presentCommunication(
    _ payload: [String: Any], senderId: Int, senderName: String,
    avatar: INImage, conversation: String, content: UNMutableNotificationContent
  ) {
    completionLock.lock()
    let pending = contentHandler != nil
    completionLock.unlock()
    guard pending else { return }
    guard currentKeyMatches() else {
      finish(content)
      return
    }
    let personId = Self.scopedIdentifier([
      payload["instanceUrl"] as? String ?? "", String(payload["userId"] as? Int ?? 0), String(senderId),
    ])
    let sender = INPerson(
      personHandle: INPersonHandle(value: personId, type: .unknown),
      nameComponents: nil, displayName: senderName, image: avatar,
      contactIdentifier: nil, customIdentifier: personId
    )
    let groupName = (payload["conversationTitle"] as? String).flatMap { value in
      value.isEmpty ? nil : INSpeakableString(spokenPhrase: value)
    }
    // The incoming recipient is inferred by iOS. No synthetic contacts are
    // created for group members absent from this deliberately small push.
    let intent = INSendMessageIntent(
      recipients: nil, outgoingMessageType: .outgoingMessageText,
      content: content.body, speakableGroupName: groupName,
      conversationIdentifier: conversation, serviceName: "Refract.Chat",
      sender: sender, attachments: nil
    )
    intent.setImage(avatar, forParameterNamed: \.sender)
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .incoming
    interaction.groupIdentifier = conversation
    // Wait for donation as required by Apple's communication notification API.
    interaction.donate { [weak self] error in
      guard let self else { return }
      guard error == nil,
        let updated = try? content.updating(from: intent),
        let result = updated.mutableCopy() as? UNMutableNotificationContent
      else {
        self.finish(content)
        return
      }
      // Keep Refract's routing, reply category and notification sound exactly as
      // prepared, while the system supplies the sender/group presentation.
      result.userInfo = content.userInfo
      result.categoryIdentifier = content.categoryIdentifier
      result.sound = content.sound
      result.threadIdentifier = conversation
      self.finish(result)
    }
  }

  static func base64URL(_ text: String) -> Data? {
    var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 {
      base64 += "="
    }
    return Data(base64Encoded: base64)
  }

  /// The secret the app made for its current sign-in. Readable once the phone has been unlocked since starting.
  private func key() -> SymmetricKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.keychainService,
      kSecAttrAccount as String: Data(Self.keychainAccount.utf8),
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let stored = item as? Data,
      let text = String(data: stored, encoding: .utf8),
      let bytes = Self.base64URL(text),
      bytes.count == 32
    else { return nil }
    return SymmetricKey(data: bytes)
  }

  /// The decrypted payload, or nil for one sealed for another sign-in, altered, or not a payload at all.
  private func open(_ userInfo: [AnyHashable: Any]) -> [String: Any]? {
    guard let wire = userInfo[Self.payloadField] as? String,
      let sealed = Self.base64URL(wire),
      let key = key(),
      let box = try? AES.GCM.SealedBox(combined: sealed),
      let plaintext = try? AES.GCM.open(box, using: key, authenticating: Data(Self.aad.utf8)),
      let payload = try? JSONSerialization.jsonObject(with: plaintext) as? [String: Any],
      payload["v"] as? Int == Self.payloadVersion,
      payload["title"] is String,
      payload["body"] is String,
      payload["type"] is String
    else { return nil }
    decryptedKeyFingerprint = key.withUnsafeBytes { Data(SHA256.hash(data: Data($0))) }
    return payload
  }

  private func present(_ payload: [String: Any], in content: UNMutableNotificationContent) {
    var route = payload
    for field in ["v", "title", "body", "sender", "conversationTitle"] {
      route.removeValue(forKey: field)
    }
    var type = payload["type"] as? String ?? "message"
    var body = payload["body"] as? String ?? ""
    let sentAt = (payload["sentAt"] as? NSNumber)?.doubleValue ?? 0
    // a ring that arrives after the call is over would only mislead: show it as missed, leading to the chat
    if type == "incoming_call" && Date().timeIntervalSince1970 * 1000 - sentAt > Self.callRingSeconds * 1000 {
      type = "message"
      body = "Missed call"
      route["type"] = "message"
      route["callStartedAt"] = sentAt
    }

    content.title = payload["title"] as? String ?? ""
    content.body = body
    switch type {
    case "incoming_call":
      content.categoryIdentifier = Self.categoryIncomingCall
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundIncomingCall))
    case "mention":
      content.categoryIdentifier = Self.categoryMention
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundMention))
    case "message":
      content.categoryIdentifier = Self.categoryMessage
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundMessage))
    case "event_invitation":
      // answered from the notification: accept, tentative or decline
      content.categoryIdentifier = Self.categoryEventInvitation
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundEvent))
      if let time = Self.eventTime(payload) { content.body = "\(body) · \(time)" }
    case "event_reminder":
      // within five minutes of the start there is nothing left to snooze to
      content.categoryIdentifier =
        payload["canSnooze"] as? Bool == true ? Self.categoryEventReminder : Self.categoryEventReminderFinal
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundEvent))
    default:
      content.categoryIdentifier = ""
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.soundMessage))
    }
    content.threadIdentifier = Self.conversationIdentifier(payload) ?? Self.eventIdentifier(payload) ?? ""

    // expo-notifications reads a remote notification's data from userInfo["body"]
    var userInfo = content.userInfo
    userInfo.removeValue(forKey: Self.payloadField)
    userInfo["body"] = route
    content.userInfo = userInfo
  }
}

/// An avatar is optional decoration: cap time, transferred bytes and decoded
/// dimensions, and never send app cookies or credentials to its media host.
private final class NotificationAvatarLoader: NSObject, URLSessionDataDelegate {
  private static let maxBytes = 1_048_576
  private var session: URLSession?
  private var bytes = Data()
  private var completion: ((Data?) -> Void)?

  static func url(_ address: String) -> URL? {
    guard address.count <= 2048, let url = URL(string: address),
      url.scheme?.lowercased() == "https", url.host != nil,
      url.user == nil, url.password == nil
    else { return nil }
    return url
  }

  func load(_ url: URL, completion: @escaping (Data?) -> Void) {
    self.completion = completion
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 3
    configuration.timeoutIntervalForResource = 4
    configuration.httpShouldSetCookies = false
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    self.session = session
    session.dataTask(with: url).resume()
  }

  func cancel() { session?.invalidateAndCancel() }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let response = response as? HTTPURLResponse, response.statusCode == 200,
      response.expectedContentLength <= Int64(Self.maxBytes),
      response.mimeType?.lowercased().hasPrefix("image/") == true
    else {
      completionHandler(.cancel)
      return
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard bytes.count + data.count <= Self.maxBytes else {
      dataTask.cancel()
      return
    }
    bytes.append(data)
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // The payload points at the final public media URL. Redirects are optional
    // decoration failures, never a reason to follow a different/insecure host.
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let callback = completion
    completion = nil
    session.finishTasksAndInvalidate()
    self.session = nil
    guard error == nil, !bytes.isEmpty,
      let source = CGImageSourceCreateWithData(bytes as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 256,
        kCGImageSourceShouldCacheImmediately: true,
      ] as CFDictionary)
    else {
      callback?(nil)
      return
    }
    callback?(UIImage(cgImage: thumbnail).pngData())
  }
}
