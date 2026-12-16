import express from "express";

import { ensureChatRateLimit } from "../../middleware/chatRateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import { channelPermissionsRequired } from "../../middleware/permission";

import MessageController from "../../controllers/message";
import SearchController from "../../controllers/search";
import MessageReactionController from "../../controllers/messageReaction";
import PollController from "../../controllers/poll";

export const messageRouter = express.Router();

messageRouter.use(authorizeJwt());

// create/send a new message; in another instance's channel it is sent there
messageRouter.post(
  "/channel/:channelId",
  ensureChatRateLimit("messages"),
  channelPermissionsRequired(["view_channel", "send_messages"], "channelId", { allowRemote: true }),
  MessageController.createMessage,
);

// post a poll as a new message. the controller also checks the channel is one
// polls belong in: a server text channel or a group chat
messageRouter.post(
  "/channel/:channelId/poll",
  ensureChatRateLimit("messages"),
  channelPermissionsRequired(["view_channel", "send_messages", "create_polls"]),
  PollController.createPoll,
);

// urgent messages the caller has not read yet, across every channel they are
// in - so it carries no channel id and no per-channel permission check
messageRouter.get("/urgent", ensureChatRateLimit("messageActions"), MessageController.listPendingUrgent);

// where a message is, by its GUID, for a link to it. no channel in the path, so the
// controller checks the caller can read the channel it is in, answering not found otherwise
messageRouter.get("/guid/:guid", ensureChatRateLimit("messageActions"), MessageController.locateMessage);

// shake the screens of the others in a private channel. sending a buzz needs
// the same permission as sending a message, since that is what it amounts to.
// in a conversation another instance owns it is passed on to the owner
messageRouter.post(
  "/channel/:channelId/buzz",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel", "send_messages"], "channelId", { allowRemote: true }),
  MessageController.buzzChannel,
);

// edit a message
messageRouter.patch(
  "/channel/:channelId/:messageId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  MessageController.updateMessage,
);

// discard a message of the caller's that is held here for a channel on an instance that can't be
// reached, or was given up on. it is in no channel, and theirs alone: no channel permission applies
messageRouter.delete(
  "/channel/:channelId/queued/:guid",
  ensureChatRateLimit("messageActions"),
  MessageController.discardQueued,
);

// delete a message
messageRouter.delete(
  "/channel/:channelId/:messageId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  MessageController.deleteMessage,
);

// search messages in a channel
messageRouter.get(
  "/channel/:channelId/search",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  SearchController.channelMessages,
);

// get messages for a channel (paginated, newest first)
messageRouter.get(
  "/channel/:channelId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  MessageController.listMessages,
);

// get messages around a specific message
messageRouter.get(
  "/channel/:channelId/around/:messageId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  MessageController.getMessagesAround,
);

// pin a message in a channel
messageRouter.post(
  "/channel/:channelId/pin/:messageId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel", "manage_pins"]),
  MessageController.pinMessage,
);

// unpin a message from a channel
messageRouter.delete(
  "/channel/:channelId/pin/:messageId",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel", "manage_pins"]),
  MessageController.unpinMessage,
);

// forward a message into another channel. the permission check for the
// destination happens in the controller, since it is a different channel
messageRouter.post(
  "/channel/:channelId/:messageId/forward",
  ensureChatRateLimit("messages"),
  channelPermissionsRequired(["view_channel"]),
  MessageController.forwardMessage,
);

// react to a message
messageRouter.put(
  "/channel/:channelId/:messageId/reactions",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel", "add_reactions"], "channelId", { allowRemote: true }),
  MessageReactionController.addReaction,
);

// remove your own reaction from a message. the key is url-encoded because a
// unicode grapheme is not path safe
messageRouter.delete(
  "/channel/:channelId/:messageId/reactions/:emojiKey",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  MessageReactionController.removeReaction,
);

// vote in a poll, change your vote, or take it back. voting is a response to a
// message, like a reaction, so it needs the same permission
messageRouter.put(
  "/channel/:channelId/:messageId/poll/votes",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel", "add_reactions"]),
  PollController.vote,
);

// end a poll early. whether the caller may is checked in the controller: its
// creator, or anyone who can delete others' messages
messageRouter.post(
  "/channel/:channelId/:messageId/poll/end",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  PollController.end,
);

// list reactions on a single message
messageRouter.get(
  "/channel/:channelId/:messageId/reactions",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  MessageReactionController.listReactions,
);

// get all pinned messages for a channel
messageRouter.get(
  "/channel/:channelId/pins",
  ensureChatRateLimit("messageActions"),
  channelPermissionsRequired(["view_channel"]),
  MessageController.listPinnedMessages,
);
