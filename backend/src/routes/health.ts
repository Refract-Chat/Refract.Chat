import type { Application } from "express";

import database from "../../models";
import { appLogger } from "../middleware/logging";
import redis from "../redis/redis";

/** The health endpoints, which container healthchecks and load balancers call. */
export function mountHealth(app: Application) {
  // the process is up
  app.get("/health", (req, res) => {
    res.json("OK");
  });

  // ready: the database and Redis both answer, so requests can be served. Container healthchecks use this,
  // so an instance whose database or Redis is gone shows unhealthy instead of up.
  app.get("/health/ready", async (req, res) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([database.sequelize.authenticate(), redis.client.ping()]),
        new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), 3000))),
      ]);
      res.json("OK");
    } catch (error) {
      appLogger.warn("not ready:", error instanceof Error ? error.message : error);
      res.status(503).json("NOT READY");
    } finally {
      clearTimeout(timer);
    }
  });
}
