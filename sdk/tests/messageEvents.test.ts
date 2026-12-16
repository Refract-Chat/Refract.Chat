import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  isAffectedByVisibility,
  MESSAGE_EVENT_TYPES,
  parseMessageEvent,
  withEdit,
  withInvite,
  withoutReactor,
  withPollTally,
  withReactor,
  withReactionViewer,
  withVisibility,
  type MessageEventKind,
} from "../src/messageEvents";
import type { IMessage, IMessagePoll, IMessageReaction, IMessageServerInvite } from "../src/types/index";

const message = (fields: Partial<IMessage> = {}): IMessage => ({
  id: 1,
  guid: "message-1",
  channelId: 10,
  createdBy: 2,
  content: "hi",
  createdAt: 1_000,
  updatedAt: 1_000,
  ...fields,
});

const thumbs = (fields: Partial<IMessageReaction> = {}): IMessageReaction => ({
  emojiKey: "👍",
  emoji: "👍",
  customEmoji: null,
  count: 1,
  me: false,
  users: [{ id: 2, username: "bob" }],
  ...fields,
});

describe("message events", () => {
  it("drops payloads that are not there or don't fit, for every kind", () => {
    for (const kind of Object.keys(MESSAGE_EVENT_TYPES) as MessageEventKind[]) {
      for (const payload of [undefined, null, "nope", 3, {}]) {
        assert.equal(parseMessageEvent(kind, payload), null, `${kind} ${JSON.stringify(payload)}`);
      }
    }
  });

  it("reads a new message, and its channel id as a number", () => {
    const sent = message();
    assert.equal(parseMessageEvent("added", { message: sent })?.message, sent);
    assert.equal(parseMessageEvent("added", { message: { ...sent, channelId: "10" } })?.message.channelId, 10);
    assert.equal(parseMessageEvent("added", { message: { ...sent, channelId: 0 } }), null);
  });

  it("derives reaction ownership from a message snapshot for each device's signed-in viewer", () => {
    const sent = message({ reactions: [thumbs({ me: false })] });
    assert.equal(withReactionViewer(sent, 2).reactions![0].me, true);
    assert.equal(withReactionViewer(sent, 1).reactions![0].me, false);
    assert.equal(withReactionViewer(sent, null).reactions![0].me, false);
    assert.equal(sent.reactions![0].me, false, "the shared payload is not mutated");
    assert.equal(withReactionViewer(message({ reactions: [thumbs({ me: true })] }), 1).reactions![0].me, false);
  });

  it("reads an edit, keeping a null mention list apart from a missing one", () => {
    const edit = parseMessageEvent("updated", { messageId: "4", content: "new", mentionUserIds: null });
    assert.deepEqual(edit, {
      messageId: 4,
      content: "new",
      mentionUserIds: null,
      mentionDirectUserIds: undefined,
      mentionRoleUserIds: undefined,
      mentionEveryone: undefined,
      isEdited: true,
    });
    assert.equal(parseMessageEvent("updated", { messageId: 4 }), null);
    assert.equal(parseMessageEvent("updated", { messageId: 4, content: "x", isEdited: false })?.isEdited, false);
  });

  it("reads deletions, invites, pins and read positions", () => {
    assert.deepEqual(parseMessageEvent("deleted", { messageId: 4 }), { messageId: 4, channelId: null });
    assert.deepEqual(parseMessageEvent("deleted", { messageId: 4, channelId: 10 }), { messageId: 4, channelId: 10 });
    assert.equal(parseMessageEvent("inviteUpdated", { messageId: 4 }), null);
    assert.deepEqual(parseMessageEvent("pinned", { messageId: 4, channelId: 10, pinnedBy: 2 }), {
      channelId: 10,
      messageId: 4,
    });
    assert.equal(parseMessageEvent("unpinned", { messageId: 4 }), null);
    assert.deepEqual(
      parseMessageEvent("readStateUpdated", {
        channelId: 10,
        lastReadAt: "2026-10-10T00:00:00.000Z",
        mentionCount: "x",
      }),
      { channelId: 10, lastReadAt: "2026-10-10T00:00:00.000Z", unreadCount: 0, mentionCount: 0 },
    );
    assert.equal(parseMessageEvent("readStateUpdated", { channelId: 10 }), null);
  });

  it("reads a reaction, naming an unknown reactor", () => {
    const change = parseMessageEvent("reactionAdded", { channelId: 10, messageId: 1, userId: 3, emojiKey: "👍" });
    assert.deepEqual(change, {
      channelId: 10,
      messageId: 1,
      userId: 3,
      username: "Unknown",
      emojiKey: "👍",
      emoji: null,
      customEmojiId: null,
    });
    assert.equal(parseMessageEvent("reactionRemoved", { channelId: 10, messageId: 1, userId: 3, emojiKey: "" }), null);
  });

  it("reads hiding and showing an author's messages", () => {
    assert.deepEqual(parseMessageEvent("visibilityChanged", { channelId: 10, authorId: 2, hiddenReason: "ban" }), {
      channelId: 10,
      authorId: 2,
      since: null,
      hiddenReason: "ban",
    });
    // a reason that isn't one shows them again
    assert.equal(
      parseMessageEvent("visibilityChanged", { channelId: 10, authorId: 2, hiddenReason: 7 })?.hiddenReason,
      null,
    );
    assert.equal(parseMessageEvent("visibilityChanged", { channelId: 10 }), null);
  });

  it("keeps a foreign custom emoji on reaction events without requiring a local picker entry", () => {
    const customEmoji = {
      id: 42,
      name: "party",
      serverId: -1,
      media: { url: "/api/v1/media/custom_emoji/media%3Aremote.example%3Aimage" },
    };
    const payload = { channelId: 10, messageId: 1, userId: 3, emojiKey: "custom:42", customEmojiId: 42, customEmoji };
    assert.deepEqual(parseMessageEvent("reactionAdded", payload)?.customEmoji, customEmoji);
    for (const invalid of [
      { ...customEmoji, id: 99 },
      { ...customEmoji, name: null },
      { ...customEmoji, media: {} },
    ]) {
      assert.equal(parseMessageEvent("reactionAdded", { ...payload, customEmoji: invalid })?.customEmoji, undefined);
    }
  });
});

describe("applying message events", () => {
  const bob = { id: 2, username: "bob" };
  const me = { id: 1, username: "me" };

  it("counts a reactor once, so our own echo changes nothing", () => {
    const first = withReactor([], { emojiKey: "👍", emoji: "👍", customEmoji: null, user: me, isMe: true });
    assert.deepEqual(first, [thumbs({ me: true, users: [me] })]);
    assert.equal(withReactor(first, { emojiKey: "👍", emoji: "👍", customEmoji: null, user: me, isMe: true }), first);

    const both = withReactor(first, { emojiKey: "👍", emoji: "👍", customEmoji: null, user: bob, isMe: false });
    assert.deepEqual(both, [thumbs({ count: 2, me: true, users: [me, bob] })]);
    assert.equal(withReactor(both, { emojiKey: "👍", emoji: "👍", customEmoji: null, user: bob, isMe: false }), both);
  });

  it("takes a reactor back, dropping the reaction at zero, and ignores one never counted", () => {
    const reactions = [thumbs({ count: 2, me: true, users: [me, bob] })];
    assert.deepEqual(withoutReactor(reactions, { emojiKey: "👍", userId: 1, isMe: true }), [
      thumbs({ count: 1, me: false, users: [bob] }),
    ]);
    assert.deepEqual(withoutReactor([thumbs()], { emojiKey: "👍", userId: 2, isMe: false }), []);
    const notMine = [thumbs()];
    assert.equal(withoutReactor(notMine, { emojiKey: "👍", userId: 1, isMe: true }), notMine);
    assert.equal(withoutReactor(notMine, { emojiKey: "👍", userId: 9, isMe: false }), notMine);
    assert.equal(withoutReactor(notMine, { emojiKey: "🎉", userId: 2, isMe: false }), notMine);
  });

  it("takes new poll tallies, and the viewer's own picks only when told them", () => {
    const poll: IMessagePoll = {
      id: 1,
      messageId: 1,
      createdBy: 2,
      question: "?",
      options: [
        { id: 1, text: "a", votes: 0, me: true },
        { id: 2, text: "b", votes: 0, me: false },
      ],
      allowMultiple: false,
      chartType: "bar" as IMessagePoll["chartType"],
      endsAt: "2026-10-10T00:00:00.000Z",
      totalVoters: 1,
    };
    const counts = parseMessageEvent("pollUpdated", { messageId: 1, options: [{ id: 2, votes: 3 }], totalVoters: 3 })!;
    const counted = withPollTally(poll, counts);
    assert.deepEqual(
      counted.options.map((option) => [option.votes, option.me]),
      [
        [0, true],
        [3, false],
      ],
    );
    assert.equal(counted.totalVoters, 3);
    assert.equal(counted.endsAt, poll.endsAt);

    const mine = parseMessageEvent("pollUpdated", { messageId: 1, options: [], myOptionIds: [2] })!;
    assert.deepEqual(
      withPollTally(poll, mine).options.map((option) => option.me),
      [false, true],
    );
  });

  it("applies an edit and an invite's new state", () => {
    const edit = parseMessageEvent("updated", { messageId: 1, content: "new", mentionUserIds: [1] })!;
    assert.deepEqual(withEdit(message({ mentionEveryone: true }), edit), {
      ...message(),
      content: "new",
      mentionUserIds: [1],
      mentionDirectUserIds: undefined,
      mentionRoleUserIds: undefined,
      mentionEveryone: undefined,
      isEdited: true,
    });
    const invite = { id: 1, serverId: 3, status: "accepted" } as IMessageServerInvite;
    assert.equal(withInvite(message(), invite).inviteStatus, "accepted");
  });

  it("hides an author's messages from a moment on, and shows them again", () => {
    const hide = { channelId: 10, authorId: 2, since: 1_000, hiddenReason: "ban" as const };
    const at = "2026-10-10T00:00:00.000Z";
    const older = message({ createdAt: 999 });
    assert.equal(withVisibility(older, hide, at), older);
    assert.equal(isAffectedByVisibility(message({ createdBy: 3 }), hide), false);
    const hidden = withVisibility(message(), hide, at);
    assert.equal(hidden.hiddenReason, "ban");
    assert.equal(hidden.hiddenAt, at);
    // hiding again leaves the first reason and time alone
    assert.equal(withVisibility(hidden, hide, "later"), hidden);

    const shown = withVisibility(hidden, { ...hide, hiddenReason: null }, at);
    assert.equal(shown.hiddenReason, null);
    assert.equal(shown.hiddenAt, null);
  });
});
