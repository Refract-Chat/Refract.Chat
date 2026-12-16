const path = require("path");

const defaultOptions = {
  log_type: "raw",
  script: "src/index.ts",
  exec_mode: "fork",
  // The backend's own tsx, so the server doesn't depend on a global install. Resolved from this file,
  // not the working directory, so it works from any cwd pm2 is started in.
  interpreter: path.join(__dirname, "node_modules/.bin/tsx"),
  // Every process writes JSON lines naming itself (src/middleware/logging.ts) to stdout, which pm2-runtime
  // passes on as they are (--raw) to the container's log: the one place they are kept, so no files of pm2's.
  out_file: "/dev/null",
  error_file: "/dev/null",
  // A process that keeps crashing is started again ever more slowly (up to 15 s apart), never given up on:
  // pm2 would otherwise mark it errored after a few quick crashes and leave it down.
  exp_backoff_restart_delay: 200,
};

module.exports = {
  apps: [
    {
      ...defaultOptions,
      name: "web",
      args: ["-w", "server"],
      instances: 1,
      env: {
        NODE_ENV: "production",
        PORT: 3000,
      },
    },
    {
      ...defaultOptions,
      name: "cron",
      args: ["-w", "cron"],
      instances: 1,
    },
    // Federation's inbox and outbox (the image sets FEDERATION_QUEUE_WORKERS=separate).
    // They always run, and have nothing to do until federation is turned on under Config.
    {
      ...defaultOptions,
      name: "inbox",
      args: ["-w", "inbox"],
      instances: 2,
    },
    {
      ...defaultOptions,
      name: "outbox",
      args: ["-w", "outbox"],
      instances: 2,
    },
    // Whatever hosts the instance reads every process's state and the web server's
    // readiness from here, on loopback (STATUS_PORT). Needs neither the database nor Redis.
    {
      ...defaultOptions,
      name: "status",
      args: ["-w", "status"],
      instances: 1,
    },
  ],
};
