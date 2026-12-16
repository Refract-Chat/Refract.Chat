import assert from "node:assert/strict";
import { test } from "node:test";
import { firstUnreadMessageId, messageRuns, messageSendStatus, startsMessageGroup } from "../src/lib/messageRows.ts";
import { newSendNonce } from "../src/lib/sendNonce.ts";

const welcome = (id, userId) => ({ id, createdBy: null, systemType: "member_joined", mentionUserIds: [userId] });

test("Alice's NEW divider stays at her welcome when Bob receives a newer welcome", () => {
  const messages = [welcome(102, 20), welcome(101, 10)];
  assert.equal(firstUnreadMessageId(messages, 1, 10), 101);
  assert.equal(firstUnreadMessageId(messages, 1, 20), 102);
});

test("unread boundaries skip own, unsent and other-audience messages while preserving deleted-author messages", () => {
  const messages = [
    { id: -1, createdBy: 30 },
    { id: 105, createdBy: 10 },
    { id: 104, createdBy: null, mentionUserIds: [] },
    welcome(103, 20),
    { id: 102, createdBy: null, mentionUserIds: null },
    welcome(101, 10),
    { id: 100, createdBy: 30 },
  ];
  assert.equal(firstUnreadMessageId(messages, 1, 10), 102);
  assert.equal(firstUnreadMessageId(messages, 2, 10), 101);
  assert.equal(firstUnreadMessageId(messages, 3, 10), 100);
  assert.equal(firstUnreadMessageId(messages, 4, 10), null, "the boundary is not guessed before unloaded history");
  assert.equal(firstUnreadMessageId(messages, 0, 10), null);
  assert.equal(firstUnreadMessageId(messages, 1, null), null);
});

test("a deleted user's message keeps its own header after a welcome event or another deleted author", () => {
  const event = { ...welcome(100, 10), createdAt: 1000 };
  const deleted = { id: 101, createdBy: null, createdAt: 2000, content: "Existing message" };
  assert.equal(startsMessageGroup(deleted, event, 7 * 60_000), true);
  assert.equal(startsMessageGroup({ ...deleted, id: 102, createdAt: 3000 }, deleted, 7 * 60_000), true);
  assert.equal(startsMessageGroup(event, deleted, 7 * 60_000), true);
  const person = { ...deleted, createdBy: 10 };
  assert.equal(startsMessageGroup({ ...person, id: 102, createdAt: 3000 }, person, 7 * 60_000), false);
});

test("an unsent message says what it waits for and what a tap or a hold on it does", () => {
  const held = { domain: "far.example", nonce: "n1", state: "queued" };
  assert.equal(messageSendStatus({}), null, "a sent message says nothing");
  // one only on its way says nothing under itself: the header of its run says "Sending…" for all of them
  assert.equal(messageSendStatus({ isPending: true }), null);
  assert.deepEqual(messageSendStatus({ isFailed: true }), {
    tone: "failed",
    text: "Not sent · tap to retry, hold to discard",
  });
  // held by our instance for one that can't be reached: it may wait for hours, so it says for what
  assert.deepEqual(messageSendStatus({ isPending: true, queued: held }), {
    tone: "sending",
    text: "Waiting for far.example · hold to cancel",
  });
  const gaveUp = { ...held, state: "failed", message: "That instance couldn't be reached." };
  assert.deepEqual(messageSendStatus({ isFailed: true, queued: gaveUp }), {
    tone: "failed",
    text: "Not sent: That instance couldn't be reached. · tap to retry, hold to discard",
  });
  assert.deepEqual(messageSendStatus({ isFailed: true, queued: { ...gaveUp, message: undefined, nonce: null } }), {
    tone: "failed",
    text: "Not sent · hold to discard",
  });
});

test("a header's run is its own message and those under it, and keeps its list while they are the same", () => {
  // newest first, as the list is: 5 and 4 are under 3, 2 is under 1
  const messages = [5, 4, 3, 2, 1].map((id) => ({ id }));
  const opens = (index) => [3, 1].includes(messages[index].id);
  const runs = messageRuns(messages, opens);
  assert.deepEqual([...runs.keys()], [3, 1]);
  assert.deepEqual(
    runs.get(3).map((message) => message.id),
    [3, 4, 5],
    "oldest first, the header's own leading",
  );
  assert.deepEqual(
    runs.get(1).map((message) => message.id),
    [1, 2],
  );
  assert.equal(runs.get(4), undefined, "one under a header opens no run");

  // a newer message joins the latest run: that run is a new list, the other is the list it was
  const more = [{ id: 6 }, ...messages];
  const next = messageRuns(more, (index) => [3, 1].includes(more[index].id), runs);
  assert.deepEqual(
    next.get(3).map((message) => message.id),
    [3, 4, 5, 6],
  );
  assert.equal(next.get(1), runs.get(1));
  // and a message that changed (delivered, edited) is a new one to its run
  const changed = more.map((message) => (message.id === 2 ? { ...message } : message));
  const after = messageRuns(changed, (index) => [3, 1].includes(changed[index].id), next);
  assert.equal(after.get(3), next.get(3));
  assert.notEqual(after.get(1), next.get(1));
});

test("each send is named apart from the others, in what the server takes as a nonce", () => {
  const nonces = new Set(Array.from({ length: 200 }, newSendNonce));
  assert.equal(nonces.size, 200);
  for (const nonce of nonces) assert.match(nonce, /^[0-9a-f]+-[0-9a-f]{16}$/);
});
