import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ACTIVITY_PROTOCOL,
  displayInstanceDomain,
  activityPageUrl,
  canSendActivityMessage,
  isActivityFrameMessage,
  MAX_ACTIVITY_MESSAGE_BYTES,
  SocketEventType,
  type ActivityHostMessage,
  type ActivityMessageEvent,
  type ActivityPushToTalkBinding,
  type ActivityUser,
  type IActivitySession,
} from "@refract-chat/sdk";

import { useLivekit } from "../../contexts/LivekitContext";
import { useSocket } from "../../contexts/SocketContext";
import { ACTIVITY_PERMISSIONS, type ActivityFrameTarget } from "../../lib/activities";
import { heldKeyBinding, normalizeVoiceInput } from "../../lib/micPipeline";
import { reportFramePushToTalk, typesCharacter } from "../../lib/pushToTalk";

interface ActivityFrameProps {
  session: IActivitySession;
  /** how to frame the page, from activityFrame(): never with the app's own rights */
  target: ActivityFrameTarget;
  self: ActivityUser;
  participants: ActivityUser[];
  /** the page asked to be closed for this person */
  onClose: () => void;
  /** Share the call stage's fullscreen state and controls when hosted there. */
  fullscreen?: { isFullscreen: boolean; onChange: (on: boolean) => void };
  /**
   * The window the frame is in: the app's, or a pop-out window's (lib/popOut.ts),
   * whose messages, focus and full screen are its own
   */
  hostWindow?: Window;
}

const isFullscreen = (element: Element | null) => !!element && element.ownerDocument.fullscreenElement === element;

/**
 * An activity's page, and Refract's end of the protocol in the SDK's
 * activity.ts: the page is told who is using it and who else has it open,
 * what it broadcasts goes to the others over this person's own socket (and
 * the server's answer comes back to it), and what theirs send comes back to
 * it. Only messages from this frame's window, from the page's origin, are
 * listened to; for a packaged activity, in an opaque origin, that is "null",
 * and the window is what tells it apart.
 *
 * Full screen requests use the call stage's controls, or the frame itself
 * when hosted alone. A sandboxed frame can't reliably do that on its own (Firefox
 * refuses an opaque origin, and the desktop app refuses every frame but
 * Refract's), while Refract's own request works everywhere, carried by the
 * click in the frame that asked.
 *
 * Push to talk is the page's to pass back too: keys pressed in a frame never
 * reach Refract's window. The page is told the binding and says when it goes
 * down and up. A press only counts while this frame has the keyboard in a
 * focused window, so a page cannot open the microphone of someone using
 * something else. Under voice activity the key passed back is push to mute's
 * instead, by the same messages: whichever key is held for the input mode in
 * use (heldKeyBinding).
 *
 * An admin refreshing the activity loads the page again, at its new address
 * (activityPageUrl), for everyone with it open.
 *
 * In a call another instance hosts, people are known to the page by that
 * instance's ids (`session.pageIds`), so that every copy of the page agrees
 * who is who whichever instance its user is on. Everything else here goes by
 * our own ids, and they are swapped at the frame: going in with `init`,
 * `participants` and `message`, coming out with a broadcast's `to`.
 */
export function ActivityFrame({
  session,
  target,
  self,
  participants,
  onClose,
  fullscreen,
  hostWindow = window,
}: ActivityFrameProps) {
  const { socket } = useSocket();
  const { audioSettings } = useLivekit();
  const frame = useRef<HTMLIFrameElement>(null);
  const voice = normalizeVoiceInput(audioSettings);
  const binding = heldKeyBinding(voice);
  // with the input mode, so the same key changing from talking to muting is a new binding that lets go of the old
  const bindingKey = binding
    ? `${voice.inputMode}:${binding.kind === "key" ? `key:${binding.code}` : `mouse:${binding.button}`}`
    : "";
  const pushToTalk = useMemo<ActivityPushToTalkBinding | null>(
    () =>
      !binding
        ? null
        : binding.kind === "key"
          ? { kind: "key", code: binding.code, ignoreInText: typesCharacter(binding) }
          : { kind: "mouse", button: binding.button },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bindingKey],
  );
  // who each of us is to the page, and back; nothing to swap in a call of our own instance's
  const pageIdsKey = session.pageIds ? JSON.stringify(session.pageIds) : "";
  const pageIds = useMemo(() => {
    if (!pageIdsKey) return null;
    const toPage = new Map<number, number>();
    const fromPage = new Map<number, number>();
    for (const [userId, pageId] of Object.entries(JSON.parse(pageIdsKey) as Record<string, number>)) {
      toPage.set(Number(userId), pageId);
      fromPage.set(pageId, Number(userId));
    }
    return { toPage, fromPage };
  }, [pageIdsKey]);
  /** as the page is told of them; nobody it has no id for */
  const forPage = useCallback(
    (people: ActivityUser[]): ActivityUser[] =>
      pageIds
        ? people.flatMap((person) => {
            const id = pageIds.toPage.get(person.id);
            return id === undefined ? [] : [{ ...person, id }];
          })
        : people,
    [pageIds],
  );
  const latest = useRef({ self, participants, onClose, pushToTalk, fullscreen, pageIds, forPage });
  latest.current = { self, participants, onClose, pushToTalk, fullscreen, pageIds, forPage };
  // whether the page last said the key is down, so it is let go if the page goes
  const talking = useRef(false);
  const { origin, sandbox } = target;

  // an opaque origin cannot be named, so a packaged page is posted to by its window alone
  const post = useCallback(
    (message: ActivityHostMessage) =>
      frame.current?.contentWindow?.postMessage(message, origin === "null" ? "*" : origin),
    [origin],
  );
  const init = useCallback(() => {
    post({
      protocol: ACTIVITY_PROTOCOL,
      type: "init",
      sessionId: session.id,
      channelId: session.channelId,
      self: latest.current.forPage([latest.current.self])[0] ?? latest.current.self,
      participants: latest.current.forPage(latest.current.participants),
      theme: document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark",
    });
    post({ protocol: ACTIVITY_PROTOCOL, type: "pushToTalk", binding: latest.current.pushToTalk });
    // a page that reloaded while full screen is told it still is
    post({
      protocol: ACTIVITY_PROTOCOL,
      type: "fullscreen",
      on: latest.current.fullscreen?.isFullscreen ?? isFullscreen(frame.current),
    });
  }, [post, session.id, session.channelId]);

  const setTalking = useCallback((pressed: boolean) => {
    if (talking.current === pressed) return;
    talking.current = pressed;
    reportFramePushToTalk(pressed);
  }, []);

  /** pass a broadcast to the server; why it was refused, or null once passed on */
  const send = useCallback(
    async (data: unknown, to?: number[]): Promise<string | null> => {
      if (!canSendActivityMessage(data)) {
        return `Activity messages must be JSON of at most ${MAX_ACTIVITY_MESSAGE_BYTES} bytes.`;
      }
      // the page names people by its ids; the instance takes ours
      const swap = latest.current.pageIds?.fromPage;
      const recipients = to && swap ? to.flatMap((id) => swap.get(id) ?? []) : to;
      try {
        const answer = await socket.emitWithAck<{ error?: string }>(SocketEventType.ACTIVITY_SEND, {
          channelId: session.channelId,
          sessionId: session.id,
          data,
          ...(recipients ? { to: recipients } : {}),
        });
        return answer?.error ?? null;
      } catch {
        return "The instance did not answer. Try again once Refract reconnects.";
      }
    },
    [socket, session.id, session.channelId],
  );

  // a layout effect, so the listener is in place before the page can say it is ready
  useLayoutEffect(() => {
    const fromPage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
      const message = event.data;
      if (!isActivityFrameMessage(message)) return;
      switch (message.type) {
        case "ready":
          init();
          break;
        case "close":
          latest.current.onClose();
          break;
        case "pushToTalk":
          // a page only speaks for the key while it has the keyboard; letting go always counts
          if (!message.pressed) setTalking(false);
          else if (hostWindow.document.hasFocus() && hostWindow.document.activeElement === frame.current)
            setTalking(true);
          break;
        case "fullscreen":
          // the browser refuses this without a recent click or key press, which the page's own counts as
          if (latest.current.fullscreen) latest.current.fullscreen.onChange(message.on);
          else if (message.on && !isFullscreen(frame.current))
            void frame.current?.requestFullscreen().catch(() => undefined);
          else if (!message.on && isFullscreen(frame.current))
            void hostWindow.document.exitFullscreen().catch(() => undefined);
          break;
        case "broadcast": {
          const { id } = message;
          void send(message.data, message.to).then((error) => {
            // a page that numbered its broadcast is told how it went
            if (id !== undefined)
              post({ protocol: ACTIVITY_PROTOCOL, type: "result", id, ...(error ? { error } : {}) });
          });
          break;
        }
      }
    };
    // the page posts to the window its frame is in
    hostWindow.addEventListener("message", fromPage);
    return () => hostWindow.removeEventListener("message", fromPage);
  }, [origin, init, send, post, setTalking, hostWindow]);

  // a new page - a new session, or a refresh - knows nothing of a key held in the old one
  const pageKey = `${session.id}:${session.activity.revision ?? 0}`;
  useEffect(() => () => setTalking(false), [pageKey, setTalking]);

  // a new binding, or none any more, lets go of the old one
  useEffect(() => {
    post({ protocol: ACTIVITY_PROTOCOL, type: "pushToTalk", binding: pushToTalk });
    return () => setTalking(false);
  }, [post, pushToTalk, setTalking]);

  useEffect(
    () =>
      socket.on(SocketEventType.ACTIVITY_MESSAGE, (event: ActivityMessageEvent) => {
        if (event?.sessionId !== session.id || event.channelId !== session.channelId) return;
        const swap = latest.current.pageIds?.toPage;
        const from = swap ? (event.fromPageId ?? swap.get(event.fromUserId)) : event.fromUserId;
        // from someone the page has no id for: it could not say who sent it
        if (from === undefined) return;
        post({ protocol: ACTIVITY_PROTOCOL, type: "message", from, data: event.data });
      }),
    [socket, post, session.id, session.channelId],
  );

  // The stage owns fullscreen while hosted there; its state also follows Escape.
  const stageFullscreen = fullscreen?.isFullscreen;
  useEffect(() => {
    if (stageFullscreen !== undefined) post({ protocol: ACTIVITY_PROTOCOL, type: "fullscreen", on: stageFullscreen });
  }, [post, stageFullscreen]);

  // A standalone frame follows the browser directly.
  useEffect(() => {
    if (stageFullscreen !== undefined) return;
    let on = isFullscreen(frame.current);
    const onChange = () => {
      if (on === isFullscreen(frame.current)) return;
      on = !on;
      post({ protocol: ACTIVITY_PROTOCOL, type: "fullscreen", on });
    };
    const { document } = hostWindow;
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [post, stageFullscreen, hostWindow]);

  // tell the page whenever someone opens or closes it
  const roster = participants.map((person) => `${person.id}:${person.name}`).join(",");
  useEffect(() => {
    post({
      protocol: ACTIVITY_PROTOCOL,
      type: "participants",
      participants: latest.current.forPage(latest.current.participants),
    });
  }, [post, roster, pageIdsKey]);

  // The page of an activity from another instance is only allowed in a frame by a policy this
  // page was served after its instance first saw that activity. One served before is refused it
  // by the browser, which says so here; a page loaded now is allowed.
  const [refused, setRefused] = useState(false);
  const pageAddress = session.activity.url;
  useLayoutEffect(() => {
    setRefused(false);
    if (!session.instance) return;
    let pageOrigin: string;
    try {
      pageOrigin = new URL(pageAddress).origin;
    } catch {
      return;
    }
    const onRefusal = (event: SecurityPolicyViolationEvent) => {
      if (!/^(frame-src|child-src|default-src)/.test(event.effectiveDirective || event.violatedDirective)) return;
      try {
        if (new URL(event.blockedURI).origin === pageOrigin) setRefused(true);
      } catch {
        // not an address: nothing of ours
      }
    };
    const { document } = hostWindow;
    document.addEventListener("securitypolicyviolation", onRefusal);
    return () => document.removeEventListener("securitypolicyviolation", onRefusal);
  }, [pageKey, pageAddress, session.instance, hostWindow]);

  if (refused && session.instance) {
    return (
      <div
        role="alert"
        className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black p-6 text-center text-sm text-white/80">
        <p className="max-w-md">
          Refract was opened before it could show activities from {displayInstanceDomain(session.instance)}. Reload it,
          then join the call and {session.activity.name} again.
        </p>
        <button
          type="button"
          className="rounded-md bg-white/15 px-3 py-1.5 font-medium text-white hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          onClick={() => window.location.reload()}>
          Reload Refract
        </button>
      </div>
    );
  }

  return (
    <iframe
      ref={frame}
      // a new session is a new page, not the last one carried over, and so is a refresh
      key={pageKey}
      src={activityPageUrl(session.activity)}
      title={session.activity.name}
      sandbox={sandbox}
      allow={ACTIVITY_PERMISSIONS}
      referrerPolicy="no-referrer"
      data-activity-frame
      className="block h-full w-full border-0 bg-black"
    />
  );
}
