import cron from "node-cron";

import { startUp, io } from "../server";
import { startWebhookServer } from "../webhookServer";
import MediaService, { S3Store } from "../services/media";
import LivekitRoomService from "../services/livekitRoom";
import AutoBadgeService from "../services/autoBadge";
import MessageSearchIndexService from "../services/messageSearchIndex";
import searchService from "../lib/search";
import ActivityService from "../services/activity";
import { MEDIA_CLEANUP_INTERVAL_MINUTES } from "../lib/mediaRetention";
import ConfigLibrary from "../lib/config";
import { createHeadlessIO } from "../services/socketCluster";
import FederationPolicy from "../federation/policy";
import FederationKeys from "../federation/keys";
import FederationQueues from "../federation/queues";
import Outbox from "../federation/outbox";
import Inbox from "../federation/inbox";
import FederationMaintenance from "../federation/maintenance";
import FederationAvailability from "../federation/availability";
import FederationMedia from "../federation/media";
import PushQueue from "../services/pushQueue";
import PushService from "../services/push";
import CalendarService from "../services/calendar";
import redis from "../redis/redis";

const startInbox = () =>
  FederationQueues.startInbox(
    FederationPolicy.whileEnabled((job) => Inbox.process(job)),
    (job, error) => Inbox.giveUp(job, error),
  );
const startOutbox = async () => {
  await FederationQueues.startOutbox(
    FederationPolicy.whileEnabled((job) => Outbox.process(job)),
    (job, error) => Outbox.giveUp(job, error),
  );
  // whoever sends also checks on instances that stopped answering, so what waits for one goes when it is back
  FederationAvailability.start();
};

/**
 * Queue worker and CRON tasks are started here.
 */
export default async function startWorker(startWorkerName: string) {
  if (startWorkerName == null) {
    console.error("startWorkerName is null");
    throw new Error("startWorkerName is null");
  }

  // every process uses search; refuse to start without it rather than fail on the first query
  searchService.assertConfigured();
  const federationQueues = ConfigLibrary.getFederationConfig().queueWorkers;

  // queue workers
  if (startWorkerName == "server") {
    if (!MediaService.isLocalStorage()) await S3Store.assertPrivateStorage(true);
    console.info("Starting API Server and Webhook Server");

    // Only this process clears, and before it serves: the queue workers start
    // alongside it, and clients rebuild calls and presence as they reconnect.
    console.info(`Cleared ${await redis.clearCache()} cached Redis keys`);

    // start main api server
    await startUp();
    // the first page served carries the activities' frame origins in its CSP
    await ActivityService.refreshFrameOrigins();

    // start webhook server (shares io instance from main server)
    await startWebhookServer(io);
    LivekitRoomService.startEnforcement();
    // here rather than in the cron worker, which has no sockets to announce awards on
    AutoBadgeService.startSchedule();
    CalendarService.startSchedule();
    // connects in the background, and builds the index if it was never finished
    MessageSearchIndexService.start();

    // phones: pushes are worked out here, where sockets tell who is at a client
    await PushQueue.start((job) => PushService.process(job));

    // other instances: everything is ready whether or not federation is on, so turning it on takes
    // effect at once. The signing key is made now if missing, so a bad path fails at startup.
    // Deliveries both ways are processed here unless workers of their own do it
    FederationKeys.ensure();
    if (federationQueues === "inline") {
      await startInbox();
      await startOutbox();
    }
    // We are up: the instances we talk to are told, so each sends what it kept for us while we were
    // away, and gets what we kept for it, now rather than when a retry comes round. Not waited for
    void FederationAvailability.announce().catch((error) =>
      console.error("error telling other instances we are up", error),
    );
  }

  // federation's inbox and outbox, when `queueWorkers: separate`. Each announces what it
  // does through a socket server with no clients of its own, which reaches the API
  // servers' clients through Redis. Several of each may run
  else if (startWorkerName == "inbox" || startWorkerName == "outbox") {
    if (federationQueues !== "separate") {
      // pm2 restarts a worker that exits; one with nothing to do stays, idle
      console.info(`Federation ${startWorkerName} worker idle: the API server processes the queues`);
      setInterval(() => undefined, 1 << 30);
      return;
    }
    FederationKeys.ensure();
    await createHeadlessIO();
    // handlers keep the message search index up to date as messages arrive, and so does the
    // outbox for the held messages it sends, whose copies come back in the owner's answer
    await searchService.connect();
    if (startWorkerName == "inbox") await startInbox();
    else await startOutbox();
  }

  // cron worker
  else if (startWorkerName == "cron") {
    console.info("Creating Cron Tasks");

    cron.schedule(`*/${MEDIA_CLEANUP_INTERVAL_MINUTES} * * * *`, async (time) => {
      try {
        console.log("running unlinked media cleanup cron task", time);
        const deleted = await MediaService.cleanupUnlinkedMedia();
        console.log(`cleaned up ${deleted} unlinked media files`);
      } catch (error) {
        console.error("error in unlinked media cleanup cron task", error);
      }
    });

    // catch up the search index on anything a live write missed, and drop deleted
    // messages once a day. the live writes keep it current between passes
    const connected = searchService.connect();
    const reconcile = (prune: boolean) => async () => {
      try {
        await connected;
        await MessageSearchIndexService.reconcile({ prune });
      } catch (error) {
        console.error("error in search index reconcile cron task", error);
      }
    };
    cron.schedule("15 * * * *", reconcile(false));
    cron.schedule("45 4 * * *", reconcile(true));

    // tidy copies of other instances' things once a day; dropping a copy tells whoever of
    // ours still sees it, through a socket server with no clients of its own
    await createHeadlessIO();
    cron.schedule("30 4 * * *", () => FederationMaintenance.runDaily());
    // and bring copies up to date with their owners, catching deliveries that never arrived
    cron.schedule("5 * * * *", () => FederationMaintenance.refreshHeld());
    // instances marked unreachable, checked as often as config says, and what waited for them sent
    cron.schedule("* * * * *", () =>
      FederationAvailability.probeDue().catch((error) => console.error("error checking unreachable instances", error)),
    );
    // cached copies of other instances' media: the unopened and, past the size limit, the least used
    cron.schedule("*/30 * * * *", () =>
      FederationMedia.pruneCache().catch((error) => console.error("error pruning cached federated media", error)),
    );

    console.info("Cron Tasks Created");
  }
}
