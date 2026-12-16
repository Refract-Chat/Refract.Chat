import database from "../../backend/models";
import redis from "../src/redis/redis";
import ConfigLibrary from "../src/lib/config";
import { cleanupConfiguredMediaStorage, cleanupIsolatedMediaBuckets, prepareConfiguredMediaStorage } from "./storage";
import { waitForSocketHandlers } from "../src/routes/socket/socket";
import IpBanService from "../src/services/ipBan";
import AnalyticsService from "../src/services/analytics";
import AutoBadgeService from "../src/services/autoBadge";
import FederationAudience from "../src/federation/audience";
import UserPeerSettingService from "../src/services/userPeerSetting";
import searchService from "../src/lib/search";
import { initializeTestDatabase, resetTestDatabase, setupStep } from "./setup";

// Setup gets its own budget on shared CI runners. Test bodies retain 15 seconds.
const SETUP_TIMEOUT_MS = 60_000;

export const mochaHooks = {
  async beforeAll() {
    this.timeout(SETUP_TIMEOUT_MS);
    await setupStep("initial database schema creation", () => initializeTestDatabase(database.sequelize));
    await setupStep("search index", () => searchService.connect());
  },

  async beforeEach() {
    this.timeout(SETUP_TIMEOUT_MS);
    await setupStep("pending socket handlers", waitForSocketHandlers);
    // badge checks run in the background after the request that caused them
    await setupStep("pending badge checks", () => AutoBadgeService.idle());
    AutoBadgeService.invalidate();
    // ids restart with the database, so a message left in the index would match a new one
    await setupStep("search index reset", () => searchService.resetForTests());
    ConfigLibrary.resetForTests();
    ConfigLibrary.initialize();

    await setupStep("database row and identity reset", () => resetTestDatabase(database.sequelize));
    // the ban list and sighting throttle are cached in memory, not in the database
    IpBanService.invalidate();
    IpBanService.resetRecordThrottle();
    AnalyticsService.invalidateCache();
    // federation reuses who hears of typing and presence for a few seconds
    FederationAudience.forgetLive();
    // Reused numeric ids must not inherit another test's per-viewer status masks.
    UserPeerSettingService.clearMaskCache();

    // ensure redis is connected before flushing
    if (!redis.client.isOpen) {
      await setupStep("Redis connection", () => redis.connect());
    }

    // flush redis cache to clear permission cache and other cached data between tests
    await setupStep("Redis database reset", () => redis.client.flushDb());

    await setupStep("test media storage", prepareConfiguredMediaStorage);
  },

  async afterAll() {
    this.timeout(SETUP_TIMEOUT_MS);
    await setupStep("pending socket handlers at shutdown", waitForSocketHandlers);
    await setupStep("pending badge checks at shutdown", () => AutoBadgeService.idle());
    // Clean configured test media storage after socket handlers have drained.
    ConfigLibrary.initialize();
    await setupStep("test media cleanup", cleanupConfiguredMediaStorage);
    await setupStep("isolated bucket cleanup", cleanupIsolatedMediaBuckets);

    if (redis.client.isOpen) {
      await setupStep("Redis shutdown", () => redis.close());
    }
  },
};
