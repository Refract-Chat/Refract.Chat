const fs = require("node:fs");
const path = require("node:path");
const { reporters } = require("mocha");

const selected = process.env.TEST_REPORTER || "dot";
const Reporter = reporters[selected] || require(path.resolve(selected));

// Aggregate across workers: a grep may select zero tests in one worker, but
// selecting zero tests across the whole run must never report success.
module.exports = class ResultReporter extends Reporter {
  constructor(runner, options) {
    super(runner, options);
    const errors = [];
    runner.on("fail", (test, error) => errors.push({ title: test.fullTitle(), stack: error.stack || error.message }));
    runner.once("end", () => {
      fs.writeFileSync(process.env.TEST_RESULT_PATH, JSON.stringify({ ...runner.stats, errors }));
    });
  }
};
