# Activities

How Refract runs [activities](../../extend/activities.md): where the catalog and sessions live, how messages are relayed, and how the app keeps a frame running.

- **Catalog:** the `Activities` table, `ActivityService` and `/api/v1/activity` ([REST endpoints](../../extend/rest-api.md)). Refreshing an activity raises its `revision`, which restarts its open frames. Packaged activities are in `backend/public/activities/`, served by `backend/src/routes/activities.ts`.
- **Sessions** are in Redis (`activity_session:<channelId>`) beside the call's live record. Leaving the call drops someone from the session, and the call ending removes it. Changes go out as `activity:session:updated`.
- **Messages** from a page travel as the `activity:send` socket event, rate limited per person (`backend/src/lib/activityRateLimit.ts`), checked against the session, and passed to the others in it as `activity:message`.
- **The protocol:** Refract's side, its types and validators, is `sdk/src/activity.ts`, shared by the app and the instance. The page's side is `backend/public/activities/refract-activity.js`, with the template styles in `refract-activity.css`.
- **On the desktop** the app is served from `refract://app`, so activities see a real origin ([Desktop app](../desktop.md#where-the-page-loads-from)).

## Keeping the frame running

A frame taken out of the document loses its page, and the call's stage goes whenever the call is off screen. So there is one frame, owned by `ActivityHost` (`frontend/src/components/activities/`) and mounted for as long as the person has the activity open. The stage's tile only leaves a slot for it: the host moves the frame into the slot with `moveBefore`, which keeps its page running, and back out before the stage goes, when it becomes the mini window.

A browser without `moveBefore` (Safari) keeps the frame in the host, laid over the slot and raised into the top layer above a full screen stage. Elsewhere full screen needs the frame in the slot, because Chrome makes everything outside a full screen element inert.

`ActivityFrame` is the protocol's app end, and `activityFrame()` (`frontend/src/lib/activities.ts`) decides each frame's sandbox.
