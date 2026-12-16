# Activities

An activity is a web page that people in a call open together: a game, a shared whiteboard, a quiz. Refract runs it in a sandboxed frame in the call and relays messages between everyone's copies, so an activity needs no server of its own.

An instance's activities are either **packaged** with the server (in `backend/public/activities/`, installed with one click) or **hosted elsewhere** over https, such as on GitHub Pages or [beside the instance](#hosting-your-own). Refract ships one packaged activity, **Basic**: a shared button with a debug sidebar that logs every message, and the place to start building your own. Both kinds use the same [activity API](#the-activity-api), versioned `refract-activity/1`.

## Installing one

Instance admins use **Manage instance → Activities**:

- **Packaged with Refract** lists what the server ships; **Install** adds one at `<BASE_URL>/activities/<id>/`.
- **Add an activity** takes a name, address and description for one hosted elsewhere. The address must use `https://` (or `http://localhost` on a development instance), must not be on the instance's own site, and must be the page's final address after redirects, since messages are accepted only from the origin registered.
- **Refresh** reloads an activity in every call with it open, past browser caches, after its page changes.

Registered origins are added to the instance's Content-Security-Policy (`frame-src`), so people see a new one the next time they load the app. An instance with its own `CSP_DIRECTIVES` must add them itself.

**If the frame stays empty**, check the page loads on its own and allows embedding, and that the registered address is the published one after any redirects. **If the list fails to load** (`ERR_BLOCKED_BY_CLIENT`), an ad or privacy extension blocked `/api/v1/activity`.

## Opening one in a call

Anyone in a call opens an activity from the call panel's **Activities** button; the others are offered to join. A call has one activity open at a time, shown on the call's stage like a screen share. It keeps running in a small window when you leave the call's page, closes for each person when they leave it, and ends when the last person leaves or the call ends.

In a voice channel of a server another instance hosts, the call and its activities are that instance's. Everyone's copy of the page talks to their own instance, which relays through the call's owner; user IDs are the same for everyone, so a page needs nothing extra. Each person's own instance must allow the activity's origin in its CSP. See "Activities in a server's call" in [Federation protocol](../internals/federation-protocol.md).

## The activity API

A page talks to Refract through `connectToRefract()`, from `refract-activity.js`: one plain module with nothing else to load, kept in `backend/public/activities/` and served by every instance at `/activities/refract-activity.js`. It goes with the app it talks to, so it always speaks that instance's version of the protocol.

- A packaged activity imports it from beside its folder: `import { connectToRefract } from "../refract-activity.js"`.
- A page hosted elsewhere copies it from an instance into its own repository, and updates the copy when the protocol's version changes.

```js
import { connectToRefract } from "./refract-activity.js";

const refract = connectToRefract();
const { self, participants, theme } = await refract.ready;

refract.onMessage((from, data) => {
  if (data.type === "move") applyMove(from, data.square);
});
refract.onParticipants((participants, { joined, left }) => showPeople(participants));

await refract.broadcast({ type: "move", square: "e4" });
```

| Member                                   | What it is                                                                                                                                                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready`                                  | Settles once Refract answers, with `sessionId`, `channelId`, `self`, `participants` and `theme` (`"dark"` or `"light"`).                                                                                                                                |
| `self`                                   | The person using this copy, `{ id, name, avatarUrl }`: their user ID (the same in everyone's copy, on whichever instance they are), the name to show (their nickname in the call's server) and an absolute picture URL or `null`. `null` until `ready`. |
| `participants`                           | Everyone with it open, this person included, in the order they joined.                                                                                                                                                                                  |
| `leader`                                 | Whoever has had it open longest: `participants[0]`. Every copy agrees who it is, so it is the one to do work only one should do. The next in line takes over when they leave.                                                                           |
| `broadcast(data, to?)`                   | Sends `data` (any JSON) to everyone else with it open, or only the user IDs in `to`. Settles once the instance has passed it on; rejects with the reason it would not.                                                                                  |
| `onMessage((from, data) => …)`           | What the others' copies broadcast. Returns a function that stops listening, as do the other `on…` methods.                                                                                                                                              |
| `onParticipants((participants, change))` | Whenever someone opens or closes it, and when the page is first told who has it open. `change` is `{ joined, left }`.                                                                                                                                   |
| `close()`                                | Leaves the activity: Refract closes it for this person, and the others carry on.                                                                                                                                                                        |
| `fullscreen`                             | Whether Refract has the page full screen.                                                                                                                                                                                                               |
| `setFullscreen(on)`                      | Asks Refract to put the page full screen, or take it out. Call it from a click or key press: the browser refuses it otherwise.                                                                                                                          |
| `onFullscreen((on) => …)`                | Whenever the page goes full screen or comes out of it, including when the person presses Esc.                                                                                                                                                           |
| `disconnect()`                           | Stops listening, as when the page tears itself down.                                                                                                                                                                                                    |

What a page can send:

- `data` must be JSON of at most 16 KiB (`MAX_ACTIVITY_MESSAGE_BYTES`).
- Each person can send about 20 messages a second on average (`ACTIVITY_MESSAGES_PER_SECOND`), in short bursts of up to 40, however many tabs or devices they have it open on. `broadcast` rejects what goes beyond that.
- Messages are not stored, and your own broadcasts are not echoed back to you.

**Push to talk** keeps working while an activity has the keyboard: `refract-activity.js` passes the person's push to talk (or push to mute) key back to Refract, so a page needs no code for it.

**Authentication.** The page holds no credentials. What it sends goes to the Refract window around it, which passes it on over the person's own connection; the instance checks they're in the call's activity before relaying it to the others. So a page can only ever act as the person using it.

### Patterns

**Name your messages.** Send objects with a `type` and switch on it, as above.

**Catch up whoever opens it late.** Nothing is stored, so someone joining has missed what came before. When their page is `ready`, have it say so, and have the leader answer them alone:

```js
await refract.ready;
refract.onMessage((from, data) => {
  if (data.type === "hello" && refract.leader.id === refract.self.id)
    refract.broadcast({ type: "state", state }, [from]);
  if (data.type === "state") state = data.state;
});
refract.broadcast({ type: "hello" });
```

Ask from the new page rather than answering when `participants` shows someone new: Refract tells the others someone joined while their page is still loading, and anything sent before it has loaded never arrives.

**Keep something continuous in step.** For something that moves on its own, such as a video's position, broadcast the change whenever someone acts, and have the leader repeat where things stand every few seconds. That pulls back anyone who drifted, and settles two people acting at once.

**Treat what others send as untrusted.** Check its shape before using it, and show names and messages as text, never as HTML.

**Fit the frame.** Build on [the template](#the-template), so the page is always exactly the frame's size: make the part that grows (a log, a list) a `.scroll` region, and size media to the box it is given rather than letting it size the box. Refract shows the activity's name, who has it open and how to leave above the frame, so the page needn't.

**Use the shared full screen controls.** Refract's activity title bar offers the same full screen control as streams and cameras. An activity can also call `setFullscreen` from its own button or keyboard shortcut; both use the call stage, keeping the participant bar and call navigation available. Refract makes the browser request because a sandboxed frame cannot reliably do so itself. Subscribe with `onFullscreen` to keep these controls in sync, including when the person presses Esc.

`backend/public/activities/basic/index.html` is the reference implementation: it shows every message as it goes.

### The template

`refract-activity.css`, beside `refract-activity.js`, is the layout and look the packaged activities share. Link it before the page's own styles: everything in it is in the `refract` cascade layer, so the page's own rules always win.

- **The frame contract.** The page fills its frame exactly and the document never scrolls. The body is three rows,
  `header`, `main` and `footer`, each optional; `main` takes what the others leave and clips what doesn't fit it.
  Only a region marked `.scroll` scrolls, and `img`, `video`, `canvas` and `svg` are never larger than their box.
- **Colours.** Refract's, as custom properties (`--bg`, `--surface`, `--raised`, `--fg`, `--muted`, `--accent`,
  `--accent-fg`, `--border`, `--danger`), dark unless the page sets `data-theme="light"` on `<html>` from `ready`'s
  `theme`.
- **Pieces.** `.bar` (a header or footer strip), `.card`, `.button` (with `.primary`, `.ghost` and `.icon`), `.input`,
  `.range` (a slider: set `--fill` to how much is filled), `.avatar` (a picture over the first letter in
  `data-initial`), `.chips`, `.status`, `.empty` and `.visually-hidden`.

A packaged activity links `../refract-activity.css`; a page hosted elsewhere copies it into its own repository, as it does the JS.

### The protocol underneath

`connectToRefract` is a thin layer over messages posted between the frame and the Refract window. A page can speak them directly. Each has `protocol: "refract-activity/1"` and a `type`; anything else is ignored.

From Refract to the page (posted only to the page's origin, or to its window for a packaged one):

| `type`         | Fields                                                                                  | When                                                       |
| -------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `init`         | `sessionId`, `channelId`, `self`, `participants`, `theme`                               | The frame loads, and again whenever the page sends `ready` |
| `participants` | `participants`                                                                          | Someone opens or closes the activity                       |
| `message`      | `from` (a user ID), `data`                                                              | Someone else's copy broadcast `data` to this one           |
| `result`       | `id`, `error` if it was refused                                                         | Answers a page's `broadcast` that carried an `id`          |
| `fullscreen`   | `on`                                                                                    | The frame went full screen or came out of it               |
| `pushToTalk`   | `binding`: `{ kind: "key", code, ignoreInText }`, `{ kind: "mouse", button }` or `null` | With `init`, and whenever the held key changes             |

From the page to Refract (posted to `window.parent` with target origin `"*"`: the page cannot know which instance it is running in, and nothing it sends is secret from the instance relaying it):

| `type`       | Fields                                          | Does                                                             |
| ------------ | ----------------------------------------------- | ---------------------------------------------------------------- |
| `ready`      |                                                 | Asks for `init`. Send it once your message listener is attached. |
| `broadcast`  | `data`, optional `to` (user IDs), optional `id` | Sends `data` to everyone else with it open, or only to `to`      |
| `close`      |                                                 | Leaves the activity for this person; the others carry on         |
| `fullscreen` | `on` (a boolean)                                | Asks Refract to put the frame full screen, or take it out        |
| `pushToTalk` | `pressed` (a boolean)                           | The push to talk key or button went down or up in the page       |

```html
<script>
  const PROTOCOL = "refract-activity/1";
  const send = (message) => parent.postMessage({ protocol: PROTOCOL, ...message }, "*");

  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.protocol !== PROTOCOL) return;
    const message = event.data;
    if (message.type === "init") start(message.self, message.participants);
    if (message.type === "participants") showPeople(message.participants);
    if (message.type === "message") apply(message.from, message.data);
  });
  send({ type: "ready" });
</script>
```

A page may keep the origin `init` came from and post only there. In a browser that is the instance's site; in the desktop app it is `refract://app`, so don't accept only `https:` origins.

## The sandbox

Every activity's frame has:

- `sandbox="allow-scripts allow-forms allow-pointer-lock allow-popups"`, plus `allow-same-origin` for a page hosted
  elsewhere: scripts, forms and pointer lock. No top-level navigation, no modal dialogs (`alert`, `confirm`), and
  popups open in the person's browser.
- `allow="autoplay; clipboard-write"`: no camera, microphone, location or other device access. The desktop app refuses
  every permission request from a frame that is not Refract's. Nor full screen: a page asks Refract for that with
  `setFullscreen`, and Refract puts the call stage full screen.
- `referrerpolicy="no-referrer"`.

A page hosted elsewhere keeps its own origin's rights: its storage, cookies and server. A packaged activity is on the instance's own site, where those rights would be the app's, so it runs without them, in an opaque origin: no
`localStorage`, cookies or IndexedDB, and its messages come from the origin `"null"`. Refract tells it apart by its window.

## Packaged activities

Each is a folder in `backend/public/activities/` with an `index.html` and an `activity.json`:

```json
{
  "name": "My activity",
  "description": "What it is, for an admin choosing one."
}
```

The instance serves the folder at `/activities/<folder>/`, beside `refract-activity.js` and `refract-activity.css`, and offers it to admins under **Packaged with Refract**. A packaged activity must not depend on storage (see [the sandbox](#the-sandbox)). Host one that needs storage [elsewhere](#hosting-your-own) instead, where it has an origin of its own.

## Hosting your own

Any static host over https works. To start one, copy `backend/public/activities/basic/` into a new repository with `refract-activity.js` and `refract-activity.css` beside it, change its import and stylesheet link from `../` to `./`, and publish it. On GitHub, Settings → Pages → deploy from the default branch gives `https://<you>.github.io/<repository>/`.

It needs a host name of its own, never the instance's, and must allow being framed (no `X-Frame-Options` or `frame-ancestors`). Then add its address to the catalog.

### Building one locally

Serve the page on `http://localhost` (for example with `npx serve` or your bundler's dev server), add that address on a development instance, and open it from a call. Use two browsers (or a browser and the desktop app) signed in as different people to see the relay work; Basic's debug sidebar (the bug in its corner) logs what Refract sends, and previews any milestone's celebration without pressing that many times. The frame is an ordinary page otherwise: its developer tools are in the browser's frame selector.
