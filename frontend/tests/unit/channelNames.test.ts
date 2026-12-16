import assert from "node:assert/strict";
import { test } from "node:test";
import type { IChannel } from "@refract-chat/sdk";
import { getPrivateChannelDisplayName } from "../../src/lib/channelNames.ts";
import { buildConversations } from "../../src/components/shell/conversations.ts";

test("a conversation left with only its current member is Just You in headings and lists", () => {
  const channel = { id: 1, members: [{ userId: 7 }] } as IChannel;
  assert.equal(getPrivateChannelDisplayName(channel, 7), "Just You");
  const [entry] = buildConversations([channel], [], 7, {});
  assert.equal(entry.name, "Just You");
  assert.equal(entry.memberCount, 1);
  assert.equal(entry.user, undefined);
});

test("unknown membership is not mistaken for a conversation with just you", () => {
  assert.equal(getPrivateChannelDisplayName({} as IChannel, 7), "Unknown User");
  assert.equal(getPrivateChannelDisplayName({ members: [] } as unknown as IChannel, 7), "Unknown User");
  assert.equal(getPrivateChannelDisplayName({ members: [{ userId: 8 }] } as IChannel, 7), "Unknown User");
});

test("an explicitly named conversation keeps its name when other members leave", () => {
  const channel = { name: "Weekend crew", members: [{ userId: 7 }] } as IChannel;
  assert.equal(getPrivateChannelDisplayName(channel, 7), "Weekend crew");
});
