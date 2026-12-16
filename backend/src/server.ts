// start the express backend server
import path from "path";
import cors from "cors";
import express from "express";

import { createServer } from "http";
import { Server, Socket } from "socket.io";
import ConfigLibrary from "./lib/config";

import { SERVER_PORT, SERVER_HOST, CORS_ORIGIN_VALUE, BASE_DOMAIN, isDevelopment } from "./lib/const";
import { createCorsOptions } from "./lib/cors";

import { apiRouter } from "./routes/api-v1";
import { mountFederation } from "./routes/federation";
import { mountHealth } from "./routes/health";
import { mountPackagedActivities } from "./routes/activities";

import errorHandler from "./middleware/errors";
import { requestLogger, errorLogger } from "./middleware/logging";
import { socketAuthMiddleware } from "./middleware/socketAuth";
import { setupSocketHandlers } from "./routes/socket/socket";
import SocketService from "./services/socket";
import { configureSocketCluster } from "./services/socketCluster";
import { startAnalyticsCollector, attachAnalyticsActivityHooks } from "./services/analyticsCollector";
import { createClusterGauges } from "./services/analyticsGauges";
import { getAnalyticsCollectionSettings, persistAnalyticsSample, purgeExpiredSamples } from "./services/analytics";
import { appLogger } from "./middleware/logging";
import EmailService from "./lib/email";
import InstanceRegistry from "./federation/registry";
import database from "../models";
import {
  securityHeaders,
  trustProxyMiddleware,
  productionSecurityMiddleware,
  logProxyConfiguration,
} from "./middleware/security";

// global socket.io instance
export let io: Server;

export async function startUp() {
  console.log("Starting up the server...");

  // create a new express application instance
  const app: express.Application = express();
  // no response names Express, including those sent before the security headers
  app.disable("x-powered-by");
  const server = createServer(app);
  const corsOptions = createCorsOptions(CORS_ORIGIN_VALUE, isDevelopment() ? undefined : `https://${BASE_DOMAIN}`);

  io = new Server(server, {
    maxHttpBufferSize: ConfigLibrary.getUploadConfig().jsonBodyLimitBytes,
    path: "/api/socket.io",
    cors: corsOptions,
  });

  const closeSocketCluster = await configureSocketCluster(io);
  const analytics = startAnalyticsCollector(io, {
    getSettings: getAnalyticsCollectionSettings,
    persistSample: persistAnalyticsSample,
    purgeExpiredSamples,
    warn: (message) => appLogger.warn(message),
    readGauges: createClusterGauges(),
  });
  const detachAnalyticsHooks = attachAnalyticsActivityHooks(database, analytics);
  server.on("close", () => {
    analytics.stop();
    detachAnalyticsHooks();
    void closeSocketCluster();
  });

  // make io available to socket service and routes via app.locals
  app.locals.io = io;
  SocketService.setIO(io);

  // socket.io authentication middleware
  io.use(socketAuthMiddleware);

  // setup socket.io event handlers
  setupSocketHandlers(io);

  // Aggregate request outcomes before security/routing middleware can reject them.
  app.use(analytics.middleware);

  // the activities packaged with Refract: framed by the app, so not given its headers
  mountPackagedActivities(app);

  // http cors
  app.use(cors(corsOptions));

  // trust proxy with IP allowlist
  app.use(trustProxyMiddleware);

  // security headers
  app.use(securityHeaders);

  // production security settings
  app.use(productionSecurityMiddleware);

  // express request logging middleware
  app.use(requestLogger);

  // serve the frontend (for production only)
  app.use(express.static("dist"));

  mountHealth(app);

  // server base API
  app.use("/api/v1", apiRouter);

  // other instances: the well-known file, and the signed server-to-server API
  mountFederation(app);

  // express error logging middleware
  app.use(errorLogger);

  // global error handler last
  app.use(errorHandler);

  if (!isDevelopment()) {
    app.get(/.*/, (req, res) => {
      res.sendFile("index.html", { root: path.join(process.cwd(), "dist") });
    });
  }

  logProxyConfiguration();
  EmailService.logConfiguration();
  // the first page served must already name the other instances' voice servers in its CSP
  void InstanceRegistry.refreshLivekitUrls();

  server.listen({ port: Number(SERVER_PORT), host: SERVER_HOST }, () => {
    console.log(`listening on port ${SERVER_PORT}`);
  });
}
