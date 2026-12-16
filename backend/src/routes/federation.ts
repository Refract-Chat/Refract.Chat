import express, { Application } from "express";

import { FEDERATION_WELL_KNOWN_PATH } from "@refract-chat/sdk";

import FederationController from "../controllers/federation";
import { federationAuth, federationRequest, requireTrustedInstance } from "../middleware/federationAuth";
import { ensureRateLimit } from "../middleware/rateLimit";
import { guid, local, oneOf } from "../federation/schema";
import PushRelayController, { PUSH_RELAY_WELL_KNOWN_PATH } from "../controllers/pushRelay";

/** A server snapshot with its recent messages is the largest thing another instance sends. */
const FEDERATION_BODY_LIMIT = "16mb";

/**
 * The server-to-server API, at /federation/v1. Bodies are read raw so the
 * signature can be checked against the exact bytes; federationAuth parses
 * them once verified.
 */
export const federationRouter = express.Router();

federationRouter.use(express.raw({ type: () => true, limit: FEDERATION_BODY_LIMIT }));
federationRouter.use(federationAuth());

// our files, by GUID, for instances whose people are opening them: many small
// requests, so they are limited on their own
federationRouter.get(
  "/media/:guid",
  ensureRateLimit({ type: "federationMedia" }),
  requireTrustedInstance(),
  federationRequest({ params: { guid: local("media") } }),
  FederationController.media,
);

federationRouter.get(
  "/media/:mediaType/:guid",
  ensureRateLimit({ type: "federationMedia" }),
  requireTrustedInstance(),
  federationRequest({ params: { guid: local("media"), mediaType: oneOf(["custom_emoji"] as const) } }),
  FederationController.media,
);

// what pages open together in a call send each other: many small requests while one is open,
// limited on their own so they never use up what everything else is allowed
federationRouter.post(
  "/activity/messages",
  ensureRateLimit({ type: "federationActivity" }),
  requireTrustedInstance(),
  federationRequest({ body: "activityMessages" }),
  FederationController.activityMessages,
);

federationRouter.use(ensureRateLimit({ type: "federation" }));

const ourServer = federationRequest({ params: { guid: local("server") } });
const ourChannel = federationRequest({ params: { guid: local("channel") } });
// a message in one of our channels may have been named by its author's instance
const aMessage = federationRequest({ params: { guid: guid("message") } });

// events: friendships, profile changes, and changes to servers and conversations we hold copies of.
// From an instance waiting for an admin they are held until the admin decides
federationRouter.post("/inbox", federationRequest({ body: "inbox" }), FederationController.inbox);

// everything else only from instances an admin has approved, signing with keys an admin accepted
federationRouter.use(requireTrustedInstance());

// asks nothing: an instance finding out whether we are here, after we stopped answering it or
// when it starts up. Hearing from it is also our cue to check it and send what waits for it
federationRouter.get("/ping", FederationController.ping);

// looking up one of our users, by username or GUID
federationRouter.get(
  "/users/:guid/presence",
  federationRequest({ params: { guid: local("user") } }),
  FederationController.presence,
);
federationRouter.get("/users/:user", FederationController.getUser);
federationRouter.get(
  "/emoji/:guid",
  federationRequest({ params: { guid: local("emoji") } }),
  FederationController.getReactionEmoji,
);

// our servers: invites, joining, leaving, and catching up
federationRouter.get("/invites/:code", FederationController.previewInvite);
federationRouter.post("/invites/:code/join", FederationController.joinInvite);
federationRouter.get("/servers/:guid", ourServer, FederationController.getServer);
federationRouter.get("/servers/:guid/soundboard", ourServer, FederationController.getServerSoundboard);
federationRouter.get("/servers/:guid/live", ourServer, FederationController.getServerLive);
federationRouter.post("/servers/:guid/leave", ourServer, FederationController.leaveServer);
// what a member's roles let them do to one of our servers, asked through their own instance
federationRouter.post(
  "/servers/:guid/manage",
  federationRequest({ params: { guid: local("server") }, body: "manage" }),
  FederationController.manageServer,
);
federationRouter.post(
  "/servers/:guid/directed-invites",
  federationRequest({ params: { guid: local("server") }, body: "issueServerInvite" }),
  FederationController.issueDirectedInvite,
);
federationRouter.get(
  "/directed-invites/:guid",
  federationRequest({ params: { guid: local("invite") } }),
  FederationController.readDirectedInvite,
);
federationRouter.post(
  "/directed-invites/:guid/cancel",
  federationRequest({ params: { guid: local("invite") } }),
  FederationController.cancelDirectedInvite,
);
federationRouter.post(
  "/directed-invites/:guid/:action",
  federationRequest({ params: { guid: local("invite"), action: oneOf(["accept", "decline"] as const) } }),
  FederationController.answerDirectedInvite,
);

// our conversations: catching up, bringing people in, and leaving
federationRouter.get("/channels/:guid", ourChannel, FederationController.getConversation);
federationRouter.post(
  "/channels/:guid/members",
  federationRequest({ params: { guid: local("channel") }, body: "conversationMembers" }),
  FederationController.addConversationMembers,
);
federationRouter.post("/channels/:guid/leave", ourChannel, FederationController.leaveConversation);

// what is open in the call of one of our voice channels, and opening, joining and leaving it
federationRouter.get("/channels/:guid/activity", ourChannel, FederationController.getChannelActivity);
federationRouter.post(
  "/channels/:guid/activity",
  federationRequest({ params: { guid: local("channel") }, body: "channelActivity" }),
  FederationController.changeChannelActivity,
);

// messages in our channels, written by people elsewhere
federationRouter.get("/channels/:guid/messages", ourChannel, FederationController.listMessages);
federationRouter.post(
  "/channels/:guid/messages",
  federationRequest({ params: { guid: local("channel") }, body: "sendMessage" }),
  FederationController.sendMessage,
);
federationRouter.patch(
  "/messages/:guid",
  federationRequest({ params: { guid: guid("message") }, body: "editMessage" }),
  FederationController.editMessage,
);
federationRouter.delete("/messages/:guid", aMessage, FederationController.deleteMessage);
federationRouter.post(
  "/messages/:guid/reactions",
  federationRequest({ params: { guid: guid("message") }, body: "reaction" }),
  FederationController.changeReaction,
);

// calls in our channels, for people elsewhere: a token for our LiveKit
federationRouter.post("/voice/route", federationRequest({ body: "voiceRoute" }), FederationController.voiceRoute);
federationRouter.post("/voice/verify", federationRequest({ body: "voiceVerify" }), FederationController.voiceVerify);
federationRouter.post("/voice/enforce", federationRequest({ body: "voiceEnforce" }), FederationController.voiceEnforce);
federationRouter.post("/voice/live", federationRequest({ body: "voiceLive" }), FederationController.voiceLive);
federationRouter.post("/voice/token", federationRequest({ body: "voiceToken" }), FederationController.voiceToken);
federationRouter.post("/voice/afk", federationRequest({ body: "voiceAfk" }), FederationController.voiceAfk);
federationRouter.post("/voice/state", federationRequest({ body: "voiceState" }), FederationController.voiceState);

/** Mount the well-known file and the server-to-server API on an app. */
export function mountFederation(app: Application) {
  app.get(PUSH_RELAY_WELL_KNOWN_PATH, PushRelayController.identity);
  app.get(FEDERATION_WELL_KNOWN_PATH, FederationController.wellKnown);
  app.use("/federation/v1", federationRouter);
}
