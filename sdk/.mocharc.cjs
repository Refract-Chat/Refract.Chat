// simple mocha configuration for the sdk package, only runs TS files via tsx
module.exports = {
  require: ["tsx/cjs"],
  extensions: ["ts"],
  spec: ["tests/**/*.test.ts"],
  timeout: 5000,
  exit: true,
  parallel: false,
  recursive: true,
};
