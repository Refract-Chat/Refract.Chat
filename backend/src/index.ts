// wrapper for cli

import task from "./bin/task";
import worker from "./bin/worker";
import { startStatusServer } from "./bin/status";

// import ServerService from "./services/server";
import UserService from "./services/user";
import ConfigLibrary from "./lib/config";
import ConfigStore from "./lib/configStore";
import InstanceKey from "./lib/instanceKey";
import { INSTANCE_DOMAIN } from "./lib/const";
import { captureConsole, logCrashes, setLogProcess } from "./middleware/logging";

import redis from "./redis/redis";

// ensure the database has been seeded before continuing
async function verifyFirstUser() {
  // const instanceCount = await ServerService.getCount();
  const userCount = await UserService.getCount();

  if (userCount === 0) {
    console.error("❌ There are no users in the database. Please register your first user before starting the server.");
    process.exit(1);
  }
}

async function start(args: string[]) {
  // a server process logs every line, crashes included, in the log's format with its name; the CLI prints
  // for whoever runs it
  if (args[0] === "-w" && args[1]) {
    setLogProcess(args[1]);
    captureConsole();
    logCrashes();
  }

  // the status process needs neither Redis nor the database, so it answers while they are down
  if (args[0] === "-w" && args[1] === "status") return startStatusServer();

  // connect redis
  await redis.connect();

  // Config must be first, as other services depend on it: the environment's is checked here (and
  // stops startup when invalid), then the instance's own settings are loaded from the database
  try {
    ConfigLibrary.initialize();
    InstanceKey.ensure();
    await ConfigLibrary.load();
  } catch (error) {
    console.error("Failed to initialize ConfigService:", error);
    process.exit(1);
  }

  // every GUID names this instance, so nothing may be created without it
  if (!INSTANCE_DOMAIN) {
    console.error("❌ BASE_DOMAIN must be set to this instance's domain, e.g. chat.example.com or localhost:8778.");
    process.exit(1);
  }

  // run single task arg
  if (args.length >= 1 && args[0].startsWith("--")) {
    try {
      await task(args[0].substring(2), args.slice(1));
    } catch (error) {
      // a failed task exits non-zero, which is how scripts and hosting tools tell
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  }

  // start worker
  if (args.length === 2 && args[0] == "-w") {
    // refuse to start if database is not seeded
    await verifyFirstUser();

    // apply settings saved by any process as soon as they are saved
    await ConfigStore.listen();

    worker(args[1]);
  }
}

const args = process.argv.slice(2);
start(args);
