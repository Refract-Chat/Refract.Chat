const { reporters } = require("mocha");

// Write the XML report CI keeps, and print failures and diffs in the job log too.
module.exports = class CIReporter extends reporters.XUnit {
  constructor(runner, options = {}) {
    options.reporterOptions ??= {};
    options.reporterOptions.suiteName ??= `Backend tests (Node ${process.version}, ${process.platform}/${process.arch})`;
    super(runner, options);
    runner.once("end", () => {
      this.epilogue();
    });
  }
};
