// livekit webhook server
// listens on a separate port to receive livekit server events
// shares socket.io instance with main server for broadcasting

import express, { Request, Response } from "express";
import { Server } from "socket.io";
import ConfigLibrary from "./lib/config";

import { WebhookReceiver } from "livekit-server-sdk";

import LivekitWebhookController from "./controllers/livekitWebhook";
import { LIVEKIT_WEBHOOK_PORT, SERVER_HOST } from "./lib/const";
import { errorLogger, requestLogger } from "./middleware/logging";
import errorHandler from "./middleware/errors";

import { LIVEKIT_WEBHOOK_API_KEY, LIVEKIT_WEBHOOK_API_SECRET } from "./lib/const";

export async function startWebhookServer(io: Server) {
  console.log("Starting LiveKit webhook server...");

  if (!LIVEKIT_WEBHOOK_API_KEY || !LIVEKIT_WEBHOOK_API_SECRET) {
    throw new Error("livekit credentials not configured for webhooks");
  }

  const app = express();
  app.disable("x-powered-by");

  const receiver = new WebhookReceiver(LIVEKIT_WEBHOOK_API_KEY, LIVEKIT_WEBHOOK_API_SECRET);

  // request logging
  app.use(requestLogger);

  // nothing on this port is for a browser: no sniffing, and no caching of its answers
  app.use((request, response, next) => {
    response.set({ "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    next();
  });

  // capture raw body for webhook signature validation
  app.use(express.raw({ type: "*/*", limit: ConfigLibrary.getUploadConfig().jsonBodyLimitBytes, inflate: false }));

  // livekit webhook endpoint
  app.post("/livekit/webhook", async (req: Request, res: Response) => {
    try {
      if (!req.headers.authorization) {
        console.error("missing webhook authorization header");
        return res.status(401).json({ error: "missing webhook authorization" });
      }

      const authHeader = req.headers.authorization as string;
      const bodyRaw = req.body;

      // process webhook
      const event = await receiver.receive(bodyRaw, authHeader);

      // dispatch based on event type
      console.log("received livekit webhook event:", event.event);

      // livekit webhook events:
      // - room_started: room is created
      // - room_finished: room is closed
      // - participant_joined: participant joins room
      // - participant_left: participant leaves room
      // - track_published: participant publishes audio/video/screen share track
      // - track_unpublished: participant unpublishes a track

      switch (event.event) {
        case "room_started":
          await LivekitWebhookController.handleRoomStarted(event);
          break;

        case "room_finished":
          await LivekitWebhookController.handleRoomFinished(event);
          break;

        case "participant_joined":
          await LivekitWebhookController.handleParticipantJoined(event);
          break;

        case "participant_left":
          await LivekitWebhookController.handleParticipantLeft(event);
          break;

        case "track_published":
          await LivekitWebhookController.handleTrackPublished(event);
          break;

        case "track_unpublished":
          await LivekitWebhookController.handleTrackUnpublished(event);
          break;

        default:
          console.log(`unhandled webhook event type: ${event.event}`);
      }

      res.json({ ok: true });
    } catch (error) {
      console.error("webhook processing error:", error);
      res.status(400).json({ error: "webhook processing failed" });
    }
  });

  // error logging
  app.use(errorLogger);

  // global error handler
  app.use(errorHandler);

  const port = typeof LIVEKIT_WEBHOOK_PORT === "string" ? parseInt(LIVEKIT_WEBHOOK_PORT) : LIVEKIT_WEBHOOK_PORT;
  app.listen({ port, host: SERVER_HOST }, () => {
    console.log(`livekit webhook server listening on port ${port}`);
  });
}
